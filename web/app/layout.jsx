import './style.css';
import Session from '../lib/session.jsx';

export const metadata = { title: 'AI Helpdesk Agent', description: 'AI help desk assistant' };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <Session>{children}</Session>
      </body>
    </html>
  );
}
