import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { LOCAL_ONLY } from './wasmLocal/localMode.ts'
import { installLuminaUmami, trackLuminaEvent } from './analytics/umami.ts'
import { installGlobalClientLogCapture } from './utils/clientLog.ts'
import { registerLocalServiceWorker } from './wasmLocal/localServiceWorker.ts'

if (!LOCAL_ONLY) {
  installGlobalClientLogCapture()
  installLuminaUmami()
  trackLuminaEvent("lumina_app_open")
} else {
  const register = () => { void registerLocalServiceWorker() }
  if (document.readyState === "complete") register()
  else window.addEventListener("load", register, { once: true })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
