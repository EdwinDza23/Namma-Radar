import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/index.css'
import '@fontsource-variable/manrope/index.css'
import './style.css'
import { CityProvider } from './app/CityProvider.tsx'
import App from './App'

createRoot(document.getElementById('root')!).render(
  <CityProvider>
    <App />
  </CityProvider>,
)
