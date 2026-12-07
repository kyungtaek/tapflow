export function handleDeviceFocusShortcut(
  event: KeyboardEvent,
  viewer: HTMLElement | null,
  deviceFocused: boolean,
  setDeviceFocused: (focused: boolean) => void,
): boolean {
  if (event.key !== 'F6' || !viewer || (!deviceFocused && !viewer.contains(document.activeElement))) return false
  event.preventDefault()
  if (!event.repeat) {
    setDeviceFocused(!deviceFocused)
    const focusControl = viewer.querySelector<HTMLButtonElement>('button[aria-keyshortcuts="F6"]')
    const selectedTab = viewer.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
    const target = deviceFocused && selectedTab && !selectedTab.closest('[hidden]') ? selectedTab : focusControl
    target?.focus()
  }
  return true
}
