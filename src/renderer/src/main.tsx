import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import ErrorBoundary from '../components/ErrorBoundary'
import './themes.css'
import './styles.css'

window.addEventListener('unhandledrejection', (event) => {
  void window.appApi.reportError('render-unhandledRejection', event.reason)
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
)
