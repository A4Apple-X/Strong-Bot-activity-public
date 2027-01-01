import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { TribunalApp } from './components/TribunalApp.tsx';
import './index.css';

function RootRouter() {
  const [path, setPath] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = (next: string) => {
    if (window.location.pathname !== next) {
      window.history.pushState({}, '', next);
      setPath(next);
    }
  };

  if (path.startsWith('/admin')) {
    return (
      <div className="relative">
        <App />
        <button
          type="button"
          onClick={() => navigate('/')}
          className="fixed bottom-4 left-4 z-40 border border-[#2A303C] bg-[#0B0D10] px-3 py-1.5 font-mono text-[11px] uppercase tracking-wider text-[#94A3B8] shadow-lg transition-colors hover:border-[#EF4444] hover:text-[#F1F3F7]"
        >
          Tribunal
        </button>
      </div>
    );
  }

  return <TribunalApp onOpenAdmin={() => navigate('/admin')} />;
}

createRoot(document.getElementById('root')!).render(<RootRouter />);
