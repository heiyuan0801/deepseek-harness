import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'chat.weilai.app',
  appName: '未来Ai',
  webDir: 'dist',
  backgroundColor: '#09072e',
  server: {
    androidScheme: 'https',
    cleartext: true,
    allowNavigation: ['*'],
  },
  ios: {
    contentInset: 'automatic',
    allowsLinkPreview: false,
    backgroundColor: '#09072e',
  },
  android: {
    allowMixedContent: true,
    backgroundColor: '#09072e',
  },
  plugins: {
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#09072e',
    },
  },
}

export default config
