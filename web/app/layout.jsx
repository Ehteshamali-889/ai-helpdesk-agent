import './style.css';

export const metadata = { title: 'ShopHelp', description: 'AI help desk assistant' };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <span className="brand">ShopHelp</span>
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
