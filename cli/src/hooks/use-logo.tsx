import React from 'react'

interface UseLogoOptions {
  /**
   * Kept for callers that still pass layout options. The plain-text header
   * does not need the available width.
   */
  availableWidth: number
  /** Unused now that no character art is drawn. */
  applySheenToChar?: (char: string, charIndex: number, lineIndex: number) => React.ReactNode
  /** Color to apply to the text variant. */
  textColor?: string
  /** Unused now that no character art is drawn. */
  accentColor?: string
  /** Unused now that no character art is drawn. */
  blockColor?: string
  /** Unused now that no character art is drawn. */
  maxHeight?: number
}

interface LogoResult {
  /** The brand name as plain text, ready to render in the UI. */
  component: React.ReactNode
  /** Empty: plain-text contexts show no character art. */
  textBlock: string
}

/**
 * Renders the brand name for the interface.
 *
 * This fork shows the name as plain text. The block-character art and the
 * mascot do not appear in the fork's screens.
 */
export const useLogo = ({ textColor }: UseLogoOptions): LogoResult => {
  const component = (
    <text style={{ wrapMode: 'none' }}>
      <b>
        {textColor ? <span fg={textColor}>Freebuff</span> : <>Freebuff</>}
      </b>
    </text>
  )

  return { component, textBlock: '' }
}
