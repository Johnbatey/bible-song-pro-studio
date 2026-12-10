import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ModalShell } from '../../src/renderer/components/modal/ModalShell';

/*
 * Every dialog in the app is drawn by this shell, so the rules it holds are
 * the rules the operator gets in all of them: the title names the dialog, the
 * close button and Escape both close it, a click on the scrim closes it, a
 * click inside does not, and the actions sit in the footer where the last
 * click left them.
 */

function open(over: Partial<React.ComponentProps<typeof ModalShell>> = {}) {
  const onClose = vi.fn();
  render(
    <ModalShell
      title="New setlist"
      subtitle="Give the service a name"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="bsp-modal__btn bsp-modal__btn--secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="bsp-modal__btn bsp-modal__btn--primary" disabled>Create setlist</button>
        </>
      }
      {...over}
    >
      <input className="bsp-modal__input" placeholder="e.g. Sunday worship" />
    </ModalShell>,
  );
  return { onClose };
}

describe('the shared dialog shell', () => {
  it('names the dialog and shows the second line under it', () => {
    open();
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('New setlist')).toBeInTheDocument();
    expect(screen.getByText('Give the service a name')).toBeInTheDocument();
    /* The title, not the body, is what names the dialog to a screen reader. */
    const titleId = screen.getByRole('dialog').getAttribute('aria-labelledby');
    expect(titleId).toBeTruthy();
    expect(document.getElementById(titleId!)?.textContent).toBe('New setlist');
  });

  it('closes on Escape', () => {
    const { onClose } = open();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on a click on the scrim, and not on a click inside the card', () => {
    const { onClose } = open();
    const dialog = screen.getByRole('dialog');
    fireEvent.mouseDown(dialog);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(dialog.parentElement!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes from the close button', () => {
    const { onClose } = open();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('puts the actions in the footer, and keeps a disabled action disabled', () => {
    open();
    const create = screen.getByRole('button', { name: 'Create setlist' });
    expect(create).toBeDisabled();
    expect(create.closest('.bsp-modal__foot')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Cancel' }).closest('.bsp-modal__foot')).not.toBeNull();
  });

  it('focuses the field the operator can type in when it opens', () => {
    open();
    expect(screen.getByPlaceholderText('e.g. Sunday worship')).toHaveFocus();
  });

  it('leaves focus alone when the caller focuses its own control', () => {
    open({ autoFocus: false });
    expect(screen.getByPlaceholderText('e.g. Sunday worship')).not.toHaveFocus();
  });

  it('takes the width it is given, and the size is a class the stylesheet owns', () => {
    open({ size: 'sm' });
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('bsp-modal');
    expect(dialog).toHaveClass('bsp-modal--sm');
  });
});
