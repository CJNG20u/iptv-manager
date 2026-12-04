import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, X } from 'lucide-react';

interface QrCodeModalProps {
  open: boolean;
  label: string;
  url: string;
  onClose: () => void;
}

export const QrCodeModal: React.FC<QrCodeModalProps> = ({ open, label, url, onClose }) => {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open || !url) return;
    let cancelled = false;
    QRCode.toDataURL(url, {
      width: 240,
      margin: 2,
      color: { dark: '#111315', light: '#FFFFFF' },
    })
      .then((res) => {
        if (!cancelled) setDataUrl(res);
      })
      .catch(() => {
        if (!cancelled) setDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, url]);

  if (!open) return null;

  const handleCopy = () => {
    navigator.clipboard?.writeText(url);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-sm rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#272C33] p-6 shadow-xl">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
              Scan to Import
            </h3>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">{label}</p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-[#232830]"
            aria-label="Close QR dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-5 flex flex-col items-center">
          <div className="p-3 bg-white rounded-xl border border-neutral-200">
            {dataUrl ? (
              <img
                src={dataUrl}
                alt={`QR code for ${label}`}
                className="w-52 h-52 block"
              />
            ) : (
              <div className="w-52 h-52 flex items-center justify-center text-xs text-neutral-500">
                Generating QR code…
              </div>
            )}
          </div>
          <p className="mt-4 w-full text-xs font-mono text-neutral-600 dark:text-neutral-300 bg-neutral-100 dark:bg-[#111315] border border-neutral-200 dark:border-[#272C33] rounded-lg px-3 py-2 break-all">
            {url}
          </p>
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition-colors whitespace-nowrap"
          >
            {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            <span>{copied ? 'Copied' : 'Copy URL'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
