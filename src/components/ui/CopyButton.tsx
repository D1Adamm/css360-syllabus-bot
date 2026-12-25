import { useEffect, useState } from 'react';
import { Button, type ButtonProps } from './Button';

/** Copies one piece of text and says so on the button. */
export function CopyButton({ text, children, ...button }: { text: string; children: string } & Pick<ButtonProps, 'variant' | 'size'>) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  useEffect(() => {
    if (copied) {
      const timer = setTimeout(() => setCopied(null), 2500);
      return () => clearTimeout(timer);
    }
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('yes');
    } catch {
      setCopied('no');
    }
  }
  return (
    <Button {...button} iconLeft="copy" onClick={() => void copy()}>
      {copied === 'yes' ? 'Copied' : copied === 'no' ? 'Copy it by hand' : children}
    </Button>
  );
}
