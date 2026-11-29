// src/renderer/components/modal.js: the app's dialog shell (#1385 step 2).
//
// One shell for every dialog, so each gets the same behaviour and look
// (the audit counted 23 hand-built shells, six title sizes and five close
// buttons, and none had a role, Escape or focus handling):
//   - role="dialog" (or "alertdialog"), aria-modal, labelled by its title
//     and described by its description
//   - focus moves in on open, is trapped while open, and returns to whatever
//     had it on close
//   - Escape and a click on the scrim close it, unless dismissible={false}
//   - one scrim, one close X, one title size, one radius, three widths
//
// Props:
//   open, onClose, title, description (string or node), children (body),
//   footer (buttons, laid out right-aligned), icon (node shown before the
//   title), size 'sm' | 'md' | 'lg', dismissible (default true),
//   role 'dialog' | 'alertdialog', initialFocus (a ref to focus first),
//   hideClose (no X; a footer button must close it), className.
//
// Bare mode (bare: true) is for a dialog that keeps its own layout while it
// moves over: Modal supplies the scrim, role, labelling (label: an
// aria-label), focus handling and Escape, and renders children straight
// into a panel built from panelProps (its own className and style). The
// title, close button and footer stay the dialog's own until it's redone.
// scrimClassName replaces the scrim's z-index class (default z-[60]).
//
// SidePanel is the same dialog behaviour for a panel that slides out
// beside the sidebar instead of sitting in the middle (Add to playlist):
// focus in, trapped and returned, Escape, aria-modal and a label, over a
// soft scrim that leaves the sidebar uncovered.
//
// ConfirmModal is the confirm dialog on top of it. Props-driven; hooks are
// qualified; loads under plain Node.

const Icons = require('./icons');
const { Button } = require('./button');
const { Checkbox } = require('./fields');

const WIDTHS = { sm: '380px', md: '480px', lg: '640px' };
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(root) {
  if (!root) return [];
  return Array.from(root.querySelectorAll(FOCUSABLE)).filter((el) => !el.hasAttribute('inert') && el.offsetParent !== null);
}

// Focus in, trap, Escape, return. Exported for the dialogs that can't use
// the shell yet. escapeInside: Escape is left to the panel's own keydown
// (SidePanel), so a field inside that handles Escape (a filter box empties
// and closes) gets it first; otherwise it's taken at the document.
//
// One dialog can open over another (the "kept updated or snapshot?" question
// over a plug-in's settings, a confirm over a dialog). Every open one listens
// on the document, so only the one on top (the last opened, `openDialogs`)
// takes Escape and Tab: the one under it closed on the same Escape.
const openDialogs = [];
function useDialogFocus(open, panelRef, { onClose, dismissible = true, initialFocus, escapeInside = false } = {}) {
  const closeRef = React.useRef(onClose);
  closeRef.current = onClose;
  React.useEffect(() => {
    if (!open) return undefined;
    const doc = globalThis.document;
    if (!doc) return undefined;
    const opener = doc.activeElement;
    const panel = panelRef.current;
    const first = (initialFocus && initialFocus.current) || focusables(panel)[0] || panel;
    if (first && first.focus) first.focus();
    const self = {};
    openDialogs.push(self);
    const onKey = (ev) => {
      if (openDialogs[openDialogs.length - 1] !== self) return;
      if (ev.key === 'Escape' && dismissible && !escapeInside) {
        ev.stopPropagation();
        if (closeRef.current) closeRef.current();
        return;
      }
      if (ev.key !== 'Tab' || !panel) return;
      const items = focusables(panel);
      if (items.length === 0) { ev.preventDefault(); return; }
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      if (ev.shiftKey && (doc.activeElement === firstEl || !panel.contains(doc.activeElement))) {
        ev.preventDefault(); lastEl.focus();
      } else if (!ev.shiftKey && doc.activeElement === lastEl) {
        ev.preventDefault(); firstEl.focus();
      }
    };
    doc.addEventListener('keydown', onKey, true);
    return () => {
      doc.removeEventListener('keydown', onKey, true);
      const at = openDialogs.indexOf(self);
      if (at !== -1) openDialogs.splice(at, 1);
      if (opener && opener.focus && doc.contains(opener)) opener.focus();
    };
  }, [open, dismissible]);
}

function Modal(props) {
  const {
    open = true, onClose, title, description, children, footer, icon, size = 'md',
    dismissible = true, role = 'dialog', initialFocus, hideClose = false, className,
    bare = false, label, panelProps, scrimClassName,
  } = props;
  const panelRef = React.useRef(null);
  const id = React.useId();
  useDialogFocus(open, panelRef, { onClose, dismissible, initialFocus });
  if (!open) return null;
  const e = React.createElement;
  const scrim = (panel) => e('div', {
    className: `modal-scrim fixed inset-0 ${scrimClassName || 'z-[60]'} flex items-center justify-center p-4`,
    onMouseDown: (ev) => { if (dismissible && ev.target === ev.currentTarget && onClose) onClose(); },
  }, panel);
  if (bare) {
    const pp = panelProps || {};
    return scrim(e('div', Object.assign({}, pp, {
      ref: panelRef, role, 'aria-modal': 'true', 'aria-label': label, tabIndex: -1,
      className: ['modal-panel focus:outline-none', pp.className].filter(Boolean).join(' '),
      style: pp.style,
    }), children));
  }
  const titleId = `${id}-title`;
  const descId = description ? `${id}-desc` : undefined;
  return scrim(
  e('div', {
    ref: panelRef,
    role,
    'aria-modal': 'true',
    'aria-labelledby': title ? titleId : undefined,
    'aria-describedby': descId,
    tabIndex: -1,
    className: ['modal-panel focus:outline-none bg-surface-card text-ink-primary w-full flex flex-col', className].filter(Boolean).join(' '),
    style: { maxWidth: WIDTHS[size] || WIDTHS.md, maxHeight: 'calc(100vh - 32px)', borderRadius: '16px', boxShadow: 'var(--shadow-lg)' },
  },
  (title || !hideClose) && e('div', { className: 'flex items-start gap-3', style: { padding: '20px 20px 0 24px' } },
    icon && e('div', { className: 'flex-shrink-0', style: { marginTop: '2px' } }, icon),
    e('h2', { id: titleId, className: 'flex-1 min-w-0', style: { margin: 0, fontSize: '20px', fontWeight: 600, lineHeight: 1.3 } }, title),
    !hideClose && e(Button, { variant: 'icon', size: 'sm', 'aria-label': 'Close', onClick: onClose, className: '-mt-1 -mr-1' },
      e(Icons.X, { className: 'w-5 h-5' }))),
  e('div', { className: 'flex-1 overflow-y-auto', style: { padding: '12px 24px 20px' } },
    description && e('div', { id: descId, className: 'text-ink-secondary', style: { fontSize: '14px', lineHeight: 1.5, whiteSpace: 'pre-line', overflowWrap: 'anywhere', userSelect: 'text' } }, description),
    children),
  footer && e('div', { className: 'flex items-center justify-end gap-2 flex-wrap', style: { padding: '0 24px 24px' } }, footer)));
}

// SidePanel props: open, onClose, label (its aria-label), children, and the
// panel's place and look (panelClassName, panelStyle: where it sits, its
// width, surface and radius), scrimStyle (where the scrim starts: it leaves
// the sidebar uncovered), panelProps / scrimProps (drag handlers and such).
function SidePanel(props) {
  const {
    open = true, onClose, label, children, panelClassName, panelStyle, panelProps, scrimStyle, scrimProps,
    zClassName = 'z-50', dismissible = true,
  } = props;
  const panelRef = React.useRef(null);
  useDialogFocus(open, panelRef, { onClose, dismissible, escapeInside: true });
  if (!open) return null;
  const e = React.createElement;
  const pp = panelProps || {};
  return e('div', { className: `fixed inset-0 ${zClassName}`, style: { pointerEvents: 'none' } },
    e('div', Object.assign({}, scrimProps, {
      role: 'presentation', 'aria-hidden': 'true',
      className: 'absolute inset-0 transition-opacity',
      style: Object.assign({ pointerEvents: 'auto', backgroundColor: 'var(--scrim-soft)' }, scrimStyle),
      onClick: () => { if (dismissible && onClose) onClose(); },
    })),
    e('div', Object.assign({}, pp, {
      ref: panelRef,
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': label,
      tabIndex: -1,
      // Escape closes it unless a field inside handled it first.
      onKeyDown: (ev) => {
        if (pp.onKeyDown) pp.onKeyDown(ev);
        if (ev.key === 'Escape' && dismissible && !ev.defaultPrevented) { ev.stopPropagation(); if (onClose) onClose(); }
      },
      className: ['absolute flex flex-col focus:outline-none', panelClassName].filter(Boolean).join(' '),
      style: Object.assign({ pointerEvents: 'auto' }, panelStyle),
    }), children));
}

const TYPE_ICON = {
  success: ['Check', 'var(--text-success)'],
  error: ['AlertTriangle', 'var(--text-danger)'],
  info: ['Info', 'var(--accent-primary)'],
};

/**
 * The confirm dialog: the app's showConfirmDialog(options) state, on Modal.
 *
 *   type          'info' | 'error' | 'success' (sets the icon)
 *   title, message
 *   onConfirm     runs on the confirm button, then the dialog closes
 *   confirmLabel  names the action; 'OK' when nothing else is offered
 *   cancelLabel   shows a Cancel button (also shown for destructive)
 *   destructive   the confirm button is the destructive fill
 *   actionButton  { label, onClick }: a fix for the problem. It becomes the
 *                 primary button and the confirm button turns secondary.
 *
 * An error that isn't destructive gets a neutral button: a red OK read as
 * "something will be deleted".
 */
function ConfirmModal({ dialog, onClose }) {
  const e = React.createElement;
  if (!dialog || !dialog.show) return null;
  return e(ConfirmModalBody, { dialog, onClose });
}

// dontShowAgain: { label, onChange(on) } adds a checkbox under the message;
// its state is reported once, when the dialog closes by any way out.
function ConfirmModalBody({ dialog, onClose: close }) {
  const e = React.createElement;
  const { type = 'info', title, message, onConfirm, onCancel, confirmLabel, cancelLabel, destructive, actionButton, dontShowAgain } = dialog;
  const [suppress, setSuppress] = React.useState(false);
  // close is the app's closeConfirmDialog: it hides the dialog and returns
  // the cancel still pending for it (null once another dialog replaced it),
  // or undefined where nothing tracks one.
  const onClose = () => {
    if (dontShowAgain && suppress && dontShowAgain.onChange) dontShowAgain.onChange(true);
    return close();
  };
  const [iconName, color] = TYPE_ICON[type] || TYPE_ICON.info;
  // Any way out that isn't the confirm button is a cancel (onCancel lets
  // confirmAsync resolve false).
  // Close first, then run the callback, so a callback that opens another
  // dialog isn't closed with this one (#1363's chained confirmations).
  const cancel = () => {
    const pending = onClose();
    // A function: the cancel still owed. null: already answered or replaced
    // by another dialog. Anything else: nothing tracks it, so onCancel.
    const fn = typeof pending === 'function' ? pending : (pending === null ? null : onCancel);
    if (fn) fn();
  };
  const confirm = () => { onClose(); if (onConfirm) onConfirm(); };
  const fix = actionButton && (() => { const fn = actionButton.onClick; cancel(); if (fn) fn(); });
  // Two-button dialogs: a cancel label, a destructive action, or a named
  // confirm with an onCancel to answer (the love-import confirmation).
  const showCancel = !!(cancelLabel || destructive || (confirmLabel && onCancel));
  const footer = [
    showCancel && e(Button, { key: 'cancel', variant: 'secondary', onClick: cancel }, cancelLabel || 'Cancel'),
    e(Button, {
      key: 'confirm',
      variant: destructive ? 'destructive' : (actionButton ? 'secondary' : 'primary'),
      onClick: confirm,
    }, confirmLabel || 'OK'),
    fix && e(Button, { key: 'fix', variant: 'primary', onClick: fix }, actionButton.label || 'Fix'),
  ].filter(Boolean);
  return e(Modal, {
    open: true,
    onClose: cancel,
    title,
    description: message,
    size: 'sm',
    role: destructive || type === 'error' ? 'alertdialog' : 'dialog',
    icon: e(Icons[iconName], { className: 'w-6 h-6', style: { color } }),
    footer,
  },
  dontShowAgain && e(DontShowAgain, { checked: suppress, onChange: setSuppress, label: dontShowAgain.label }));
}

// The "Don’t show this again" checkbox under a dialog's message (the
// confirm dialog's, the unsaved-friend warning's). onChange(on).
function DontShowAgain({ checked, onChange, label }) {
  const e = React.createElement;
  return e('label', {
    className: 'flex items-start gap-2 cursor-pointer text-ink-secondary',
    style: { marginTop: '14px', fontSize: '13px', lineHeight: 1.4 },
  },
  e(Checkbox, {
    checked,
    onChange: (on) => onChange && onChange(on),
    style: { marginTop: '2px' },
  }),
  label || 'Don’t show this again');
}

module.exports = { Modal, SidePanel, ConfirmModal, ConfirmModalBody, DontShowAgain, useDialogFocus, MODAL_WIDTHS: WIDTHS };
