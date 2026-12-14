import type { EngineInterface } from 'claude-code'

type StripUi = Pick<ReturnType<EngineInterface['ui']['resolve']>, 'Box' | 'Button' | 'Text'>

/** Each element key the strip draws, scoped to the mod. */
export const STRIP_KEYS = { row: 'antigravity', open: 'antigravity:open' } as const

/**
 * The one-line strip above the step band (agreed mockup overlay-content.html, contract-overlay-content.json): a dim
 * ⌂, the folder /antigravity opens, and a plain `a: Open in Antigravity` button.
 */
export function drawStrip(ui: StripUi, label: string, onOpen: () => void) {
  const { Box, Button, Text } = ui

  return (
    <Box key={STRIP_KEYS.row} flexDirection="row" justifyContent="space-between">
      <Box flexShrink={1} minWidth={0} overflow="hidden">
        <Text dimColor>⌂ </Text>
        <Text wrap="truncate-end">{label}</Text>
      </Box>
      <Box flexShrink={0} marginLeft={2}>
        <Button key={STRIP_KEYS.open} plain hotkey="a" label="Open in Antigravity" onPress={onOpen} />
      </Box>
    </Box>
  )
}
