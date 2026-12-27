import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/index.css'
import '@fontsource-variable/manrope/index.css'
import './style.css'
import { CityProvider } from './app/CityProvider.tsx'
import { AppErrorBoundary } from './components/AppErrorBoundary.tsx'
import App from './App'

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary variant="app">
    <CityProvider>
      <App />
    </CityProvider>
  </AppErrorBoundary>,
)
