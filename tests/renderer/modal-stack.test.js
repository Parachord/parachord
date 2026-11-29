/**
 * @jest-environment jsdom
 *
 * One dialog over another (the "kept updated or snapshot?" question over a
 * plug-in's settings, a confirm over a dialog): Escape and Tab belong to the
 * one on top. Each Modal listens on the document, so without a stack the
 * dialog underneath closed on the same Escape and pulled Tab back into
 * itself.
 */
global.React = global.React || require('react');
global.ReactDOM = global.ReactDOM || require('react-dom');
const React = global.React;
const { createRoot } = require('react-dom/client');
const { act } = require('react');
const { Modal } = require('../../src/renderer/components/modal');

global.IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;

function Harness({ log }) {
  const [outer, setOuter] = React.useState(true);
  const [inner, setInner] = React.useState(true);
  log.outer = outer; log.inner = inner; log.setInner = setInner;
  return h(React.Fragment, null,
    outer && h(Modal, { title: 'Outer', onClose: () => setOuter(false) }, h('button', { type: 'button', id: 'outer-a' }, 'A'), h('button', { type: 'button', id: 'outer-b' }, 'B')),
    inner && h(Modal, { title: 'Inner', onClose: () => setInner(false) }, h('button', { type: 'button', id: 'inner-a' }, 'C')));
}

const press = (key, opts = {}) => act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...opts })); });

let host, root, log;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  log = {};
  act(() => root.render(h(Harness, { log })));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

test('Escape closes only the dialog on top; the next Escape closes the one under it', () => {
  press('Escape');
  expect(log.inner).toBe(false);
  expect(log.outer).toBe(true);
  press('Escape');
  expect(log.outer).toBe(false);
});

test('Tab stays in the dialog on top', () => {
  const innerPanel = document.getElementById('inner-a').closest('[role="dialog"]');
  const inInner = () => innerPanel.contains(document.activeElement);
  expect(inInner()).toBe(true);
  for (let i = 0; i < 4; i++) {
    press('Tab');
    expect(inInner()).toBe(true);
    press('Tab', { shiftKey: true });
    expect(inInner()).toBe(true);
  }
});

test('once the top one closes, the one under it takes Escape again', () => {
  act(() => log.setInner(false));
  press('Escape');
  expect(log.outer).toBe(false);
});
