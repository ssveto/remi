export function shuffleArray<T>(array: T[]): void {
  // fisher yates shuffle algo
  for (let i = array.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const temp = array[i];
    array[i] = array[j];
    array[j] = temp;
  }
}



// Card base sizes (the ones at 1:1 scale when gameWidth == DESIGN_WIDTH)
export const BASE_CARD_WIDTH = 109.5;
export const BASE_CARD_HEIGHT = 156;
