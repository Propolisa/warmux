// Rectangles packed into a square page in shelves (rows of the height of their
// first rectangle, filled left to right): the images a game draws are a few
// hundred, of a few sizes, and freed only all at once (reset).
export class Shelves {
  private shelves: { y: number; height: number; x: number }[] = []
  private top = 0
  constructor(readonly size: number) {}

  /** Where a width × height rectangle goes, or null when the page is full. */
  place(width: number, height: number): [number, number] | null {
    if (width > this.size || height > this.size) return null
    // A shelf it fits, not wasting over a quarter of its height, else a new one
    let shelf = this.shelves.find((s) => height <= s.height && height * 4 >= s.height * 3 && s.x + width <= this.size)
    if (!shelf) {
      if (this.top + height > this.size) return null
      this.shelves.push((shelf = { y: this.top, height, x: 0 }))
      this.top += height
    }
    const at: [number, number] = [shelf.x, shelf.y]
    shelf.x += width
    return at
  }

  reset() { this.shelves = []; this.top = 0 }
}
