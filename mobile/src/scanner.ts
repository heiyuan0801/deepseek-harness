/**
 * Native QR code scanner wrapper for Capacitor Android & iOS via ML Kit Barcode Scanning.
 */
import { Capacitor } from '@capacitor/core'
import { BarcodeFormat, BarcodeScanner } from '@capacitor-mlkit/barcode-scanning'

export function isNativeMobile(): boolean {
  return Capacitor.isNativePlatform()
}

export async function scanPairingQrCode(): Promise<string | null> {
  if (!isNativeMobile()) {
    throw new Error('浏览器预览不支持原生扫码，请直接点击「粘贴配对码」或在 Android/iOS 真机中使用扫一扫。')
  }
  const { camera } = await BarcodeScanner.requestPermissions()
  if (camera !== 'granted' && camera !== 'limited') {
    throw new Error('请先在系统设置中授予「未来Ai」相机权限以扫描电脑配对二维码。')
  }
  const { barcodes } = await BarcodeScanner.scan({
    formats: [BarcodeFormat.QrCode],
  })
  const first = barcodes[0]?.rawValue?.trim()
  return first || null
}
