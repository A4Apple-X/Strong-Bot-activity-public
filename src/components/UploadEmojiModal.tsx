import { useEffect, useRef, useState } from 'react';
import { Upload, X } from 'lucide-react';

interface UploadEmojiModalProps {
  open: boolean;
  roles: Array<{ id: string; name: string; colorHex: string; managed: boolean }>;
  onClose: () => void;
  onUpload: (payload: { name: string; image: string; roles: string[] }) => Promise<void>;
}

const EMOJI_NAME_RE = /^[a-zA-Z0-9_]{2,32}$/;
const MAX_BYTES = 256 * 1024;
const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/gif'];

function suggestNameFromFile(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '');
  return base
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
}

export function UploadEmojiModal({ open, roles, onClose, onUpload }: UploadEmojiModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [fileSizeKb, setFileSizeKb] = useState<number | null>(null);
  const [selectedRoles, setSelectedRoles] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName('');
    setImageDataUrl(null);
    setFileSizeKb(null);
    setSelectedRoles([]);
    setError(null);
  }, [open]);

  if (!open) return null;

  const assignableRoles = roles.filter((r) => r.name !== '@everyone' && !r.managed);

  const handleFile = (file: File | undefined) => {
    if (!file) return;
    setError(null);

    if (!ALLOWED_TYPES.includes(file.type)) {
      setError('Unsupported file type. Use PNG, JPEG, or GIF.');
      return;
    }
    if (file.size > MAX_BYTES) {
      setError(`File is ${Math.ceil(file.size / 1024)} KB. Discord requires 256 KB or less.`);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImageDataUrl(reader.result);
        setFileSizeKb(Math.max(1, Math.round(file.size / 1024)));
        if (!name.trim()) {
          setName(suggestNameFromFile(file.name));
        }
      }
    };
    reader.onerror = () => setError('Could not read the selected image.');
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = name.trim();
    if (!imageDataUrl) {
      setError('Select a PNG, JPEG, or GIF image.');
      return;
    }
    if (!EMOJI_NAME_RE.test(cleaned)) {
      setError('Name must be 2–32 characters using letters, numbers, and underscores only.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await onUpload({ name: cleaned, image: imageDataUrl, roles: selectedRoles });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload emoji.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Upload new emoji"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="w-full max-w-lg rounded-xl border border-line-strong bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line px-6 py-4">
          <h2 className="text-base font-semibold text-ink">Upload Emoji</h2>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-ink-subtle hover:bg-surface-hover hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5 p-6">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              handleFile(e.dataTransfer.files?.[0]);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-6 py-6 text-center transition-colors ${
              dragging
                ? 'border-accent bg-accent/10'
                : 'border-line-strong bg-canvas hover:border-ink-subtle'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/gif"
              className="hidden"
              onChange={(e) => handleFile(e.target.files?.[0])}
            />
            {imageDataUrl ? (
              <div className="flex items-center gap-4">
                <div className="flex h-16 w-16 items-center justify-center rounded-lg discord-dark-bg">
                  <img src={imageDataUrl} alt="Preview dark" className="h-12 w-12 object-contain" />
                </div>
                <div className="flex h-16 w-16 items-center justify-center rounded-lg discord-light-bg">
                  <img src={imageDataUrl} alt="Preview light" className="h-12 w-12 object-contain" />
                </div>
                <div className="flex h-16 w-16 items-center justify-center rounded-lg checker-bg">
                  <img src={imageDataUrl} alt="Preview alpha" className="h-12 w-12 object-contain" />
                </div>
              </div>
            ) : (
              <>
                <Upload className="h-6 w-6 text-ink-muted" />
                <p className="mt-2.5 text-sm font-medium text-ink">Drop image or click to browse</p>
                <p className="mt-1 text-xs text-ink-subtle">PNG, JPEG, or GIF · Max 256 KB · 128×128 recommended</p>
              </>
            )}
            {fileSizeKb !== null && (
              <p className="mt-3 text-xs text-ink-muted tabular-nums">
                {fileSizeKb} KB / 256 KB · Click to replace
              </p>
            )}
          </div>

          <div>
            <label htmlFor="upload-emoji-name" className="block text-xs font-medium text-ink-muted">
              Emoji name
            </label>
            <div className="mt-1.5 flex items-center rounded-lg border border-line bg-canvas px-3 focus-within:border-accent">
              <span className="font-mono text-sm text-ink-subtle">:</span>
              <input
                id="upload-emoji-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="wave_hello"
                maxLength={32}
                className="w-full bg-transparent px-1 py-2 font-mono text-sm text-ink placeholder:text-ink-subtle focus:outline-none"
              />
              <span className="font-mono text-sm text-ink-subtle">:</span>
            </div>
          </div>

          {assignableRoles.length > 0 && (
            <div>
              <span className="block text-xs font-medium text-ink-muted">
                Restrict to roles (optional)
              </span>
              <div className="mt-1.5 max-h-32 space-y-1 overflow-y-auto rounded-lg border border-line bg-canvas p-2">
                {assignableRoles.map((role) => (
                  <label
                    key={role.id}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs hover:bg-surface-hover"
                  >
                    <input
                      type="checkbox"
                      checked={selectedRoles.includes(role.id)}
                      onChange={() =>
                        setSelectedRoles((prev) =>
                          prev.includes(role.id) ? prev.filter((id) => id !== role.id) : [...prev, role.id]
                        )
                      }
                      className="h-3.5 w-3.5 accent-[#5865F2]"
                    />
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: role.colorHex }}
                    />
                    <span className="truncate text-ink">{role.name}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {error && (
            <p className="rounded-lg border border-[#DC2626]/40 bg-[#DC2626]/10 px-3 py-2 text-xs text-[#FCA5A5]">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="whitespace-nowrap shrink-0 rounded-lg border border-line px-4 py-2 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !imageDataUrl}
              className="whitespace-nowrap shrink-0 rounded-lg bg-accent px-4 py-2 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-45"
            >
              {submitting ? 'Uploading...' : 'Upload Emoji'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
