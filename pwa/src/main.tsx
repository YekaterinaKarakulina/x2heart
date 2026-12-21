import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app'
import { TakeLinkLogin } from './sensor/login.ts'
import './style.css'

// the token of a login link must be in localStorage before the Client starts
TakeLinkLogin()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
