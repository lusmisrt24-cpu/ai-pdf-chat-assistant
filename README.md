# AI PDF Chat Assistant

Upload a PDF, then chat with it. Built with FastAPI + FAISS + Gemini (backend) and React (frontend), using a Retrieval-Augmented Generation (RAG) pipeline.

## Features
- Upload and chat with multiple PDFs
- Answers grounded in the document's actual content (RAG)
- User authentication (signup/login)
- Chat history per document
- Voice input and text-to-speech
- Dark/light mode
- Export chat as a text file

## Tech stack
Backend: FastAPI, SQLAlchemy, SQLite, FAISS, sentence-transformers, Google Gemini API
Frontend: React (Vite), custom CSS

## Running locally

Backend:
cd backend, then activate venv, then pip install -r requirements.txt, then uvicorn app:app --reload --port 8000

Frontend:
cd frontend, then npm install, then npm run dev

---

## Copyright

Copyright © 2026 Lusi Mishra. All rights reserved.

This project is published for portfolio and educational viewing purposes only. No permission is granted to copy, redistribute, modify, or commercially use this project's source code without prior written permission from the author.
