import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'PeerDrop',
    short_name: 'PeerDrop',
    description: 'Send files of any size directly between devices. End-to-end encrypted, nothing stored on a server.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#f4f4f5',
    theme_color: '#f4f4f5',
    categories: ['productivity', 'utilities'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
