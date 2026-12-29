export type Position = {
  digest: string
  page: number
  x: number
  y: number
  zoom: string
}

export const positionKey = (id: number) => 'knowledge:pdf:' + id

export function savedPosition(id: number, digest: string, pages: number) {
  try {
    const pos: Position | null = JSON.parse(
      localStorage.getItem(positionKey(id)) || 'null',
    )
    if (
      pos?.digest === digest &&
      Number.isInteger(pos.page) &&
      pos.page >= 1 &&
      pos.page <= pages
    )
      return pos
  } catch {
    // A missing or unreadable position should behave like an unopened PDF.
  }
}
