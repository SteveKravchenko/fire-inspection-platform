export interface Stop {
  id: string;
  lat: number | null;
  lng: number | null;
}

const distance = (a: Stop, b: Stop) => {
  const rad = Math.PI / 180;
  const x = (b.lng! - a.lng!) * rad * Math.cos(((a.lat! + b.lat!) / 2) * rad);
  const y = (b.lat! - a.lat!) * rad;
  return Math.hypot(x, y) * 6371;
};
const length = (stops: Stop[]) => stops.slice(1).reduce((sum, stop, i) => sum + distance(stops[i]!, stop), 0);

/** Nearest neighbour from the first stop, then 2-opt. Straight-line distance, which is enough for a suggestion. */
export function suggestRoute<T extends Stop>(stops: T[]): T[] {
  const placed = stops.filter((stop) => stop.lat !== null && stop.lng !== null);
  const rest = stops.filter((stop) => stop.lat === null || stop.lng === null);
  if (placed.length < 3) return [...placed, ...rest];
  const left = placed.slice(1);
  let route = [placed[0]!];
  while (left.length) {
    const here = route.at(-1)!;
    let nearest = 0;
    left.forEach((stop, i) => {
      if (distance(here, stop) < distance(here, left[nearest]!)) nearest = i;
    });
    route.push(...left.splice(nearest, 1));
  }
  for (let improved = true; improved;) {
    improved = false;
    for (let i = 1; i < route.length - 1; i++)
      for (let j = i + 1; j < route.length; j++) {
        const candidate = [...route.slice(0, i), ...route.slice(i, j + 1).reverse(), ...route.slice(j + 1)];
        if (length(candidate) < length(route) - 1e-9) {
          route = candidate;
          improved = true;
        }
      }
  }
  return [...route, ...rest];
}
