import type {Metadata} from 'next';
import './globals.css'; // Global styles

export const metadata: Metadata = {
  title: 'AI App Builder',
  description: 'No-code AI app builder that turns plain-language prompts into live working HTML or React apps.',
  openGraph: {
    title: 'AI App Builder',
    description: 'No-code AI app builder that turns plain-language prompts into live working HTML or React apps.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'AI App Builder',
    description: 'No-code AI app builder that turns plain-language prompts into live working HTML or React apps.',
  },
};

export default function RootLayout({children}: {children: React.ReactNode}) {
  return (
    <html lang="en" className="dark">
      <body className="bg-[#0A0A0F] text-[#F4F4F5] antialiased selection:bg-[#7C6CFF]/30 selection:text-white" suppressHydrationWarning>
        {children}
      </body>
    </html>
  );
}
