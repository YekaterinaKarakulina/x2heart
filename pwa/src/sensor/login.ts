// The member's login on this browser until the account service exists
// (docs/design.md, section 10): the X2 token in localStorage x2heart.token
// and the member's name in x2heart.user.  A link #/sensor?user=<u>&token=<t>
// stores both once; TakeLinkLogin then removes them from the address bar and
// the history, so the token stays off the screen.

export const TOKEN_KEY = 'x2heart.token'
export const USER_KEY = 'x2heart.user'

// Store the user and token the location hash carries, and drop them from the
// hash, keeping its other options; the link is one of the sensor page, since
// #/member?user=<u> names the member to show.  Run it before the X2 Client starts, which
// reads the token once.
export function TakeLinkLogin(): void {
  const [page, query] = location.hash.split('?')
  if (!query || page !== '#/sensor') {
    return
  }
  const q = new URLSearchParams(query)
  const user = q.get('user')
  const token = q.get('token')
  if (user === null && token === null) {
    return
  }
  if (user) {
    localStorage.setItem(USER_KEY, user)
  }
  if (token) {
    localStorage.setItem(TOKEN_KEY, token)
  }
  q.delete('user')
  q.delete('token')
  const rest = q.toString()
  history.replaceState(history.state, '', `${location.pathname}${location.search}${page}${rest ? `?${rest}` : ''}`)
}
