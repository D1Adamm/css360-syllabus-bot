import { useEffect, useRef, useState } from 'react';
import { Button } from '../ui/Button';

/** A command to type on another computer, already filled in. */
export function Command({ children, label }: { children: string; label: string }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const codeRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (copied) {
      const timer = setTimeout(() => setCopied(null), 2500);
      return () => clearTimeout(timer);
    }
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(children);
      setCopied('yes');
    } catch {
      // Copying needs https. Selecting it leaves one key press.
      if (codeRef.current) {
        window.getSelection()?.selectAllChildren(codeRef.current);
      }
      setCopied('no');
    }
  }

  return (
    <div className="command">
      <code ref={codeRef}>{children}</code>
      <Button size="sm" variant="secondary" aria-label={`Copy the command: ${label}`} onClick={() => void copy()}>
        {copied === 'yes' ? 'Copied' : copied === 'no' ? 'Selected' : 'Copy'}
      </Button>
      <span className="ui-visually-hidden" role="status">
        {copied === 'yes' ? 'Copied' : copied === 'no' ? 'Selected. Copy it with your keyboard.' : ''}
      </span>
    </div>
  );
}
