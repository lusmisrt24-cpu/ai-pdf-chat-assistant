import { useState, useRef, useEffect } from 'react'
import ReactMarkdown from 'react-markdown'
import {
  Upload, Send, FileText, Loader2, BookMarked, Sparkles,
  Mic, MicOff, Download, Trash2, Sun, Moon, Plus,
  Volume2, VolumeX, Copy, Check, LogOut
} from 'lucide-react'
import Auth from './Auth'
import './App.css'

const API_URL = 'http://127.0.0.1:8000'
const STORAGE_KEY = 'pdfchat_history_v1'
const TOKEN_KEY = 'pdfchat_token'

function loadHistory() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}
  } catch {
    return {}
  }
}

function App() {
  const [token, setToken] = useState(localStorage.getItem(TOKEN_KEY))
  const [docs, setDocs] = useState([])
  const [activeDocId, setActiveDocId] = useState(null)
  const [uploading, setUploading] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const [historyByDoc, setHistoryByDoc] = useState(loadHistory)
  const [question, setQuestion] = useState('')
  const [asking, setAsking] = useState(false)
  const [listening, setListening] = useState(false)
  const [voiceSupported, setVoiceSupported] = useState(false)
  const [speakingIndex, setSpeakingIndex] = useState(null)
  const [copiedIndex, setCopiedIndex] = useState(null)
  const [theme, setTheme] = useState('dark')
  const fileInputRef = useRef(null)
  const chatEndRef = useRef(null)
  const recognitionRef = useRef(null)

  const activeDoc = docs.find(d => d.doc_id === activeDocId) || null
  const messages = activeDocId ? (historyByDoc[activeDocId] || []) : []

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(historyByDoc))
  }, [historyByDoc])

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, asking])

  useEffect(() => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SpeechRecognition) return
    const recog = new SpeechRecognition()
    recog.continuous = false
    recog.interimResults = false
    recog.lang = 'en-US'
    recog.onresult = (e) => {
      const transcript = e.results[0][0].transcript
      setQuestion(prev => (prev ? prev + ' ' : '') + transcript)
    }
    recog.onend = () => setListening(false)
    recog.onerror = () => setListening(false)
    recognitionRef.current = recog
    setVoiceSupported(true)
  }, [])

  // Load this user's documents from the backend once logged in
  useEffect(() => {
    if (!token) return
    fetch(`${API_URL}/documents`, {
      headers: { 'Authorization': `Bearer ${token}` }
    })
      .then(res => res.ok ? res.json() : [])
      .then(data => setDocs(data))
      .catch(() => {})
  }, [token])

  function handleLogin(accessToken) {
    localStorage.setItem(TOKEN_KEY, accessToken)
    setToken(accessToken)
  }

  function handleLogout() {
    localStorage.removeItem(TOKEN_KEY)
    setToken(null)
    setDocs([])
    setActiveDocId(null)
  }

  function toggleListening() {
    if (!recognitionRef.current) return
    if (listening) {
      recognitionRef.current.stop()
      setListening(false)
    } else {
      recognitionRef.current.start()
      setListening(true)
    }
  }

  function toggleSpeak(text, index) {
    if (speakingIndex === index) {
      window.speechSynthesis.cancel()
      setSpeakingIndex(null)
      return
    }
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.rate = 1
    utterance.onend = () => setSpeakingIndex(null)
    utterance.onerror = () => setSpeakingIndex(null)
    window.speechSynthesis.speak(utterance)
    setSpeakingIndex(index)
  }

  function copyText(text, index) {
    navigator.clipboard.writeText(text)
    setCopiedIndex(index)
    setTimeout(() => setCopiedIndex(null), 1500)
  }

  function addMessage(docId, msg) {
    setHistoryByDoc(prev => ({ ...prev, [docId]: [...(prev[docId] || []), msg] }))
  }

  async function uploadFile(file) {
    if (!file || file.type !== 'application/pdf') return
    setUploading(true)
    const formData = new FormData()
    formData.append('file', file)
    try {
      const res = await fetch(`${API_URL}/upload`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` },
        body: formData
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'Upload failed')
      setDocs(prev => [...prev, data])
      setActiveDocId(data.doc_id)
      addMessage(data.doc_id, {
        role: 'assistant',
        text: `I've read through "${data.filename}" — ${data.num_chunks} sections indexed. Ask me anything about it.`,
        sources: []
      })
    } catch (err) {
      alert(`Upload failed: ${err.message}`)
    } finally {
      setUploading(false)
    }
  }

  function handleDrop(e) {
    e.preventDefault()
    setDragActive(false)
    uploadFile(e.dataTransfer.files[0])
  }

  async function removeDoc(docId, e) {
    e.stopPropagation()
    try {
      await fetch(`${API_URL}/documents/${docId}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      })
    } catch {}
    setDocs(prev => prev.filter(d => d.doc_id !== docId))
    setHistoryByDoc(prev => {
      const copy = { ...prev }
      delete copy[docId]
      return copy
    })
    if (activeDocId === docId) setActiveDocId(null)
  }

  function exportChat() {
    if (!activeDoc || messages.length === 0) return
    const lines = messages.map(m => `${m.role === 'user' ? 'You' : 'Assistant'}: ${m.text}`)
    const blob = new Blob([lines.join('\n\n')], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${activeDoc.filename.replace('.pdf', '')}_chat.txt`
    a.click()
    URL.revokeObjectURL(url)
  }

  async function askQuestion() {
    const q = question.trim()
    if (!q || !activeDocId || asking) return
    addMessage(activeDocId, { role: 'user', text: q, sources: [] })
    setQuestion('')
    setAsking(true)
    try {
      const res = await fetch(`${API_URL}/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ doc_id: activeDocId, question: q })
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'Something went wrong')
      addMessage(activeDocId, { role: 'assistant', text: data.answer, sources: data.sources_used || [] })
    } catch (err) {
      addMessage(activeDocId, { role: 'assistant', text: `Error: ${err.message}`, sources: [] })
    } finally {
      setAsking(false)
    }
  }

  if (!token) {
    return <Auth onLogin={handleLogin} />
  }

  return (
    <div className="app">
      <aside className="dock">
        <div className="brand-row">
          <div className="brand">
            <BookMarked size={22} strokeWidth={2} />
            <span>PDF Chat</span>
          </div>
          <div className="dock-actions">
            <button className="icon-btn" onClick={() => setTheme(t => t === 'dark' ? 'light' : 'dark')} title="Toggle theme">
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <button className="icon-btn" onClick={handleLogout} title="Log out">
              <LogOut size={16} />
            </button>
          </div>
        </div>

        <div
          className={`dropzone compact ${dragActive ? 'active' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDragActive(true) }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
        >
          <input
            type="file"
            accept=".pdf"
            ref={fileInputRef}
            style={{ display: 'none' }}
            onChange={(e) => { uploadFile(e.target.files[0]); e.target.value = '' }}
          />
          {uploading ? (
            <><Loader2 className="spin" size={20} /><p>Reading…</p></>
          ) : (
            <><Plus size={18} /><p>Add a PDF</p></>
          )}
        </div>

        <div className="doc-list">
          {docs.length === 0 && <p className="empty-hint">No documents yet</p>}
          {docs.map(d => (
            <div
              key={d.doc_id}
              className={`doc-card ${d.doc_id === activeDocId ? 'active' : ''}`}
              onClick={() => setActiveDocId(d.doc_id)}
            >
              <FileText size={18} />
              <div className="doc-meta">
                <p className="doc-name" title={d.filename}>{d.filename}</p>
                <span>{d.num_chunks} sections</span>
              </div>
              <button className="icon-btn ghost" onClick={(e) => removeDoc(d.doc_id, e)} title="Remove">
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>

        <div className="dock-footer">
          <Sparkles size={14} />
          <span>Answers are grounded in your document</span>
        </div>
      </aside>

      <main className="chat">
        <div className="chat-topbar">
          <span className="active-doc-label">
            {activeDoc ? activeDoc.filename : 'No document selected'}
          </span>
          <button className="export-btn" onClick={exportChat} disabled={!activeDoc || messages.length === 0}>
            <Download size={14} /> Export chat
          </button>
        </div>

        <div className="chat-scroll">
          {!activeDoc && (
            <div className="empty-state">
              <h1>Read. Ask. Understand.</h1>
              <p>Add a PDF on the left to start a conversation with it.</p>
            </div>
          )}

          {messages.map((m, i) => (
            <div key={i} className={`msg-row ${m.role}`}>
              <div className="bubble">
                <div className="bubble-content">
                  {m.role === 'assistant' ? (
                    <ReactMarkdown>{m.text}</ReactMarkdown>
                  ) : (
                    <p>{m.text}</p>
                  )}
                </div>

                {m.role === 'assistant' && (
                  <div className="bubble-actions">
                    <button className="mini-btn" onClick={() => copyText(m.text, i)} title="Copy">
                      {copiedIndex === i ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                    <button className="mini-btn" onClick={() => toggleSpeak(m.text, i)} title="Read aloud">
                      {speakingIndex === i ? <VolumeX size={13} /> : <Volume2 size={13} />}
                    </button>
                  </div>
                )}

                {m.sources && m.sources.length > 0 && (
                  <div className="sources">
                    <span className="sources-label">Highlighted from the document</span>
                    {m.sources.map((s, j) => (
                      <div key={j} className="excerpt">{s.slice(0, 220)}{s.length > 220 ? '…' : ''}</div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}

          {asking && (
            <div className="msg-row assistant">
              <div className="bubble thinking">
                <Loader2 className="spin" size={16} />
                <span>Searching the document…</span>
              </div>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        <div className="composer">
          <input
            type="text"
            placeholder={activeDoc ? "Ask something about this document…" : "Select a PDF to begin"}
            value={question}
            disabled={!activeDoc}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && askQuestion()}
          />
          {voiceSupported && (
            <button
              className={`mic-btn ${listening ? 'listening' : ''}`}
              onClick={toggleListening}
              disabled={!activeDoc}
              title="Voice input"
            >
              {listening ? <MicOff size={18} /> : <Mic size={18} />}
            </button>
          )}
          <button onClick={askQuestion} disabled={!activeDoc || asking || !question.trim()}>
            <Send size={18} />
          </button>
        </div>
      </main>
    </div>
  )
}

export default App