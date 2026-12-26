import './style.css';

export const metadata = { title: 'AI Helpdesk Agent', description: 'AI help desk assistant' };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <span className="brand">AI Helpdesk Agent</span>
          <nav>
            <a href="/">Customer chat</a>
            <a href="/admin">Admin desk</a>
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
