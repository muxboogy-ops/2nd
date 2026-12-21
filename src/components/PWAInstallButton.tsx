import { useState } from 'react'
import { Check, Copy, Download, HelpCircle, WifiOff, X } from 'lucide-react'
import { useOnlineStatus, usePWAInstall } from '@/src/hooks/usePWAInstall'

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall()
  const [showGuide, setShowGuide] = useState(false)
  const [copied, setCopied] = useState(false)

  if (isInstalled) return null

  const inIframe = typeof window !== 'undefined' && window.self !== window.top
  const isDevHost =
    typeof window !== 'undefined' &&
    (window.location.hostname.startsWith('ais-dev-') ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1')
  const currentUrl = typeof window !== 'undefined' ? window.location.origin : ''

  const handleClick = async () => {
    if (isInstallable) {
      await install()
      return
    }
    setShowGuide(true)
  }

  const copyUrl = async () => {
    if (!currentUrl) return
    try {
      await navigator.clipboard.writeText(currentUrl)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Ignore clipboard permission errors
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        title={
          isInstallable
            ? 'Install Boogie Replay for offline use'
            : 'How to install Boogie Replay for offline use'
        }
        className={`flex h-7 items-center gap-1.5 rounded border px-2 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
          isInstallable
            ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
            : 'border-[#1d3559] bg-[#0d1c31] text-[#a8c2e6] hover:border-cyan-400/40 hover:text-cyan-200'
        }`}
      >
        {isInstallable ? (
          <>
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Install App</span>
          </>
        ) : (
          <>
            <HelpCircle className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Offline</span>
          </>
        )}
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[2px] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowGuide(false)
          }}
        >
          <div className="w-full max-w-sm rounded-lg border border-[#223d66] bg-[#0b1628] shadow-2xl shadow-black/70 overflow-hidden">
            <div className="flex items-center justify-between border-b border-[#182b47] px-4 py-3">
              <h2 className="text-[13.5px] font-semibold text-[#edf4ff]">
                How to Use Boogie Replay Offline
              </h2>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close modal"
                className="rounded p-1 text-[#7e98bc] hover:bg-[#13253f] hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 text-[12.5px] leading-relaxed text-[#c9d9f0] space-y-3">
              {(inIframe || isDevHost) && (
                <div className="rounded border border-amber-400/35 bg-amber-500/10 p-2.5 text-[11.5px] text-amber-100 space-y-1.5">
                  <p className="font-semibold">Why the one-click prompt isn&apos;t shown here</p>
                  <p>
                    {inIframe
                      ? 'This app is running inside a preview frame. Browsers only allow app installation from a standalone published tab.'
                      : 'This is a live preview/development server, not the published offline build. Publish the app first, then open the published link to install it offline.'}
                  </p>
                  {inIframe && currentUrl && (
                    <div className="flex items-center gap-1.5 pt-1">
                      <code className="flex-1 truncate rounded bg-[#060d18] px-2 py-1 font-mono text-[10.5px] text-cyan-200">
                        {currentUrl}
                      </code>
                      <button
                        type="button"
                        onClick={() => void copyUrl()}
                        className="flex h-6 shrink-0 items-center gap-1 rounded border border-[#1d3559] bg-[#0d1c31] px-2 text-[10.5px] font-medium text-[#e6eefb] hover:border-cyan-400/50 cursor-pointer"
                      >
                        {copied ? <Check className="h-3 w-3 text-emerald-300" /> : <Copy className="h-3 w-3" />}
                        {copied ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {isIOS ? (
                <div className="space-y-1.5">
                  <p className="font-semibold text-[#edf4ff]">On iPhone / iPad (Safari)</p>
                  <p>1. Open the published link in Safari.</p>
                  <p>2. Tap Safari&apos;s <strong>Share</strong> icon, then <strong>Add to Home Screen</strong>.</p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <p className="font-semibold text-[#edf4ff]">On Chrome / Edge</p>
                  <p>1. Open the published link in its own browser tab.</p>
                  <p>
                    2. In <strong>Chrome&apos;s top bar</strong> (not inside the app), click the{' '}
                    <strong>⋮ menu → Cast, save, and share → Install page as app</strong> (or the
                    install icon next to the bookmark star).
                  </p>
                </div>
              )}

              <p className="text-[11px] text-[#7e98bc]">
                Once installed from the published link, the entire app and your imported CSV
                datasets run completely offline.
              </p>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus()
  if (isOnline) return null

  return (
    <div className="fixed bottom-3 left-3 z-50 flex items-center gap-2 rounded-md border border-amber-400/40 bg-[#1a1608]/95 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 shadow-lg">
      <WifiOff className="h-3.5 w-3.5 text-amber-300" />
      <span>Offline mode — local data active</span>
    </div>
  )
}
