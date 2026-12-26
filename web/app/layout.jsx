import './style.css';

export const metadata = { title: 'AI Helpdesk Agent', description: 'AI help desk assistant' };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        {children}
      </body>
    </html>
  );
}
