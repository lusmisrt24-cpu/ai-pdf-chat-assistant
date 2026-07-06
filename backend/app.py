import os
import shutil
import uuid

from fastapi import FastAPI, UploadFile, File, HTTPException, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import OAuth2PasswordRequestForm
from pydantic import BaseModel
from sqlalchemy.orm import Session

from pypdf import PdfReader
from langchain_text_splitters import RecursiveCharacterTextSplitter
from sentence_transformers import SentenceTransformer
import numpy as np
import faiss
from google import genai
from dotenv import load_dotenv

from database import init_db, get_db, User, Document, ChatMessage
from auth import hash_password, verify_password, create_access_token, get_current_user

load_dotenv()

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

UPLOAD_DIR = "uploads"
os.makedirs(UPLOAD_DIR, exist_ok=True)

embedding_model = SentenceTransformer("all-MiniLM-L6-v2")
EMBEDDING_DIM = 384

gemini_client = genai.Client(api_key=os.getenv("GEMINI_API_KEY"))
GEMINI_MODEL_NAME = "gemini-2.5-flash"

# FAISS indexes still live in memory (rebuilt/kept per doc_id).
# Ownership, filenames, and chat history now live in the database.
FAISS_INDEXES = {}  # doc_id -> {"chunks": [...], "index": faiss index}


@app.on_event("startup")
def on_startup():
    init_db()


@app.get("/")
def root():
    return {"message": "Backend is running!"}


# ---------------------- AUTH ----------------------

class SignupRequest(BaseModel):
    email: str
    password: str


@app.post("/signup")
def signup(request: SignupRequest, db: Session = Depends(get_db)):
    existing = db.query(User).filter(User.email == request.email).first()
    if existing:
        raise HTTPException(status_code=400, detail="Email already registered")

    user = User(email=request.email, hashed_password=hash_password(request.password))
    db.add(user)
    db.commit()
    db.refresh(user)

    token = create_access_token({"sub": user.email})
    return {"access_token": token, "token_type": "bearer"}


@app.post("/login")
def login(form_data: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    user = db.query(User).filter(User.email == form_data.username).first()
    if not user or not verify_password(form_data.password, user.hashed_password):
        raise HTTPException(status_code=401, detail="Incorrect email or password")

    token = create_access_token({"sub": user.email})
    return {"access_token": token, "token_type": "bearer"}


@app.get("/me")
def get_me(current_user: User = Depends(get_current_user)):
    return {"email": current_user.email}


# ---------------------- DOCUMENTS ----------------------

@app.post("/upload")
async def upload_pdf(
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF files are allowed")

    doc_id = str(uuid.uuid4())
    save_path = os.path.join(UPLOAD_DIR, f"{doc_id}.pdf")

    with open(save_path, "wb") as f:
        shutil.copyfileobj(file.file, f)

    reader = PdfReader(save_path)
    full_text = ""
    for page in reader.pages:
        full_text += (page.extract_text() or "") + "\n"

    if not full_text.strip():
        raise HTTPException(status_code=422, detail="Couldn't extract text from this PDF.")

    splitter = RecursiveCharacterTextSplitter(chunk_size=1000, chunk_overlap=200)
    chunks = splitter.split_text(full_text)

    embeddings = embedding_model.encode(chunks, show_progress_bar=False)
    embeddings = np.array(embeddings).astype("float32")

    index = faiss.IndexFlatL2(EMBEDDING_DIM)
    index.add(embeddings)
    FAISS_INDEXES[doc_id] = {"chunks": chunks, "index": index}

    doc_record = Document(
        id=doc_id,
        filename=file.filename,
        num_chunks=len(chunks),
        owner_id=current_user.id,
    )
    db.add(doc_record)
    db.commit()

    return {
        "doc_id": doc_id,
        "filename": file.filename,
        "num_chunks": len(chunks),
        "message": "PDF uploaded and indexed."
    }


@app.get("/documents")
def list_documents(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    docs = db.query(Document).filter(Document.owner_id == current_user.id).all()
    return [{"doc_id": d.id, "filename": d.filename, "num_chunks": d.num_chunks} for d in docs]


@app.delete("/documents/{doc_id}")
def delete_document(doc_id: str, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    doc_record = db.query(Document).filter(Document.id == doc_id, Document.owner_id == current_user.id).first()
    if not doc_record:
        raise HTTPException(status_code=404, detail="Document not found")

    db.query(ChatMessage).filter(ChatMessage.document_id == doc_id).delete()
    db.delete(doc_record)
    db.commit()
    FAISS_INDEXES.pop(doc_id, None)
    return {"message": "Deleted"}


# ---------------------- CHAT ----------------------

class ChatRequest(BaseModel):
    doc_id: str
    question: str


@app.get("/documents/{doc_id}/history")
def get_history(doc_id: str, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    doc_record = db.query(Document).filter(Document.id == doc_id, Document.owner_id == current_user.id).first()
    if not doc_record:
        raise HTTPException(status_code=404, detail="Document not found")
    msgs = db.query(ChatMessage).filter(ChatMessage.document_id == doc_id).order_by(ChatMessage.id).all()
    return [{"role": m.role, "text": m.text} for m in msgs]


@app.post("/chat")
async def chat_with_pdf(
    request: ChatRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc_record = db.query(Document).filter(
        Document.id == request.doc_id, Document.owner_id == current_user.id
    ).first()
    if not doc_record:
        raise HTTPException(status_code=404, detail="Document not found")

    if request.doc_id not in FAISS_INDEXES:
        raise HTTPException(status_code=410, detail="This document's index expired (server restarted). Please re-upload it.")

    faiss_data = FAISS_INDEXES[request.doc_id]

    question_embedding = embedding_model.encode([request.question])
    question_embedding = np.array(question_embedding).astype("float32")

    k = 3
    distances, indices = faiss_data["index"].search(question_embedding, k)
    relevant_chunks = [faiss_data["chunks"][i] for i in indices[0]]
    context = "\n\n".join(relevant_chunks)

    prompt = f"""Answer the question using ONLY the context below.
If the answer isn't in the context, say you don't know based on the document.
Format your answer using Markdown where it helps readability (bold key terms, use bullet points or numbered lists for multiple items, etc.). Keep it natural — don't over-format simple answers.

Context:
{context}

Question: {request.question}

Answer:"""

    response = gemini_client.models.generate_content(
        model=GEMINI_MODEL_NAME,
        contents=prompt
    )
    answer_text = response.text

    db.add(ChatMessage(document_id=request.doc_id, role="user", text=request.question))
    db.add(ChatMessage(document_id=request.doc_id, role="assistant", text=answer_text))
    db.commit()

    return {
        "answer": answer_text,
        "sources_used": relevant_chunks
    }