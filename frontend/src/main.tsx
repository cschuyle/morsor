import { StrictMode, Suspense, lazy, useState, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import './index.css'
import { RequireAuth } from './RequireAuth'
import { installNotInDemoNotice } from './demoNotice'

installNotInDemoNotice()

// Each page is its own file, fetched when its route is first opened: a device downloads the
// desktop or the mobile page, not both.
const App = lazy(() => import('./App'))
const About = lazy(() => import('./About'))
const MobileApp = lazy(() => import('./MobileApp'))
const MobileAbout = lazy(() => import('./MobileAbout'))
const History = lazy(() => import('./History'))
const TroveGroups = lazy(() => import('./TroveGroups'))
const Login = lazy(() => import('./Login'))

function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
    (window.innerWidth > 0 && window.innerWidth < 768)
}

const PREFER_DESKTOP_KEY = 'morsorPreferDesktop'

function getPreferDesktop(): boolean {
  try {
    return sessionStorage.getItem(PREFER_DESKTOP_KEY) === 'true'
  } catch {
    return false
  }
}

function RootOrRedirect() {
  const location = useLocation()
  const [mobile, setMobile] = useState<boolean | null>(null)
  const [preferDesktop, setPreferDesktop] = useState(getPreferDesktop)
  useEffect(() => {
    setMobile(isMobileDevice())
    setPreferDesktop(getPreferDesktop())
  }, [])
  if (mobile === null) return null
  if (mobile && !preferDesktop) return <Navigate to={`/mobile${location.search}`} replace />
  return <App />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Suspense fallback={null}>
      <Routes>
        <Route path="/" element={<RequireAuth><RootOrRedirect /></RequireAuth>} />
        <Route path="/about" element={<RequireAuth><About /></RequireAuth>} />
        <Route path="/history" element={<RequireAuth><History /></RequireAuth>} />
        <Route path="/trove-groups" element={<RequireAuth><TroveGroups /></RequireAuth>} />
        <Route path="/login" element={<Login />} />
        <Route path="/mobile" element={<RequireAuth><MobileApp /></RequireAuth>} />
        <Route path="/mobile/about" element={<RequireAuth><MobileAbout /></RequireAuth>} />
      </Routes>
      </Suspense>
    </BrowserRouter>
  </StrictMode>,
)
