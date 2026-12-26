import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

/* Stylesheet order: colors, tokens, base, then components and page styles. */
import './styles/fonts.css';
import './styles/colors.css';
import './styles/tokens.css';
import './styles/base.css';
import './components/ui/ui.css';
import './styles/ask.css';
import './styles/dropzone.css';
import './styles/questions.css';
import './styles/model.css';
import './styles/todo.css';
import './styles/pages.css';
import './styles/utilities.css';

import App from './App.tsx';
import { startTheme } from './lib/theme';

startTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
