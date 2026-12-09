'use client'

import type { ReactNode } from 'react'

interface ModalFormProps {
  /** The dialog's primary action, the same one its submit button stands for. */
  onSubmit: () => void
  /**
   * Mirrors the primary button's disabled state (required field empty, save
   * running). The browser already skips implicit submission when the submit
   * button is disabled; this guards the handler too, so Enter can never
   * do something the button cannot.
   */
  isDisabled?: boolean
  children: ReactNode
}

/**
 * Wraps a modal's header, body and footer in a real <form> so pressing Enter
 * in a field runs the primary action (N89). Put it directly inside
 * ModalContent, give the primary button type="submit" (and no onPress, or a
 * click would run it twice) and leave the other buttons as they are: HeroUI's
 * Button defaults to type="button", which never submits.
 *
 * What the browser gives for free, without keydown handlers:
 * - Enter in a Textarea inserts a newline.
 * - Enter on an open Select/Autocomplete/date picker picks the option.
 * - A screen reader announces the dialog's fields as a form.
 *
 * `display: contents` keeps the header/body/footer as direct flex children of
 * ModalContent, so the layout is unchanged. `noValidate` because validation
 * lives in the dialog's own state, not in native browser bubbles.
 */
export function ModalForm({ onSubmit, isDisabled = false, children }: ModalFormProps) {
  return (
    <form
      noValidate
      className="contents"
      onSubmit={(e) => {
        e.preventDefault()
        // A form inside a portal still bubbles React events to the page's
        // own forms, if any. This submit belongs to the dialog only.
        e.stopPropagation()
        if (isDisabled) return
        onSubmit()
      }}
    >
      {children}
    </form>
  )
}
