'use client';
import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import qrcode from 'qrcode-generator';
import { Btn, Icon, Label, spring } from './ui';

/** Bottom sheet with the share link, a locally generated QR code, copy and native share. */
export function InviteSheet({ link, open, onClose, password }: { link: string | null; open: boolean; onClose: () => void; password: boolean }) {
  const [copied, setCopied] = useState(false);
  const qrSvg = useMemo(() => {
    if (!link) return '';
    const qr = qrcode(0, 'M');
    qr.addData(link);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }, [link]);

  const copy = async () => {
    if (!link) return;
    await navigator.clipboard.writeText(link);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  const share = () => link && navigator.share?.({ title: 'PeerDrop transfer', text: 'Files for you on PeerDrop (peer-to-peer, end-to-end encrypted)', url: link }).catch(() => {});

  return (
    <AnimatePresence>
      {open && link && (
        <motion.div className="k-sheet-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
          <motion.div
            className="k-sheet"
            role="dialog"
            aria-label="Invite peer"
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={spring}
            drag="y"
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.6 }}
            onDragEnd={(_, info) => info.offset.y > 120 && onClose()}
            onClick={(ev) => ev.stopPropagation()}
          >
            <div className="k-sheet-grip" />
            <div className="k-row-between">
              <Label>INVITE_PEER</Label>
              <button className="k-icon-btn" onClick={onClose} aria-label="Close">
                <Icon.X />
              </button>
            </div>
            <motion.div className="k-qr" initial={{ scale: 0.85, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ ...spring, delay: 0.08 }} dangerouslySetInnerHTML={{ __html: qrSvg }} />
            <div className="k-link-box" title={link}>
              {link}
            </div>
            <p className="k-hint">
              The decryption key lives after <code>#</code> and never reaches the server.
              {password && ' Share the password through a different channel.'} Keep this tab open while peers download.
            </p>
            <div className="k-row gap">
              <Btn onClick={copy} className="grow">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span key={copied ? 'ok' : 'copy'} className="k-row gap-s" initial={{ y: 8, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -8, opacity: 0 }}>
                    {copied ? <Icon.Check /> : <Icon.Copy />} {copied ? 'COPIED' : 'COPY LINK'}
                  </motion.span>
                </AnimatePresence>
              </Btn>
              {typeof navigator !== 'undefined' && 'share' in navigator && (
                <Btn variant="outline" onClick={share}>
                  <Icon.Share /> SHARE
                </Btn>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
