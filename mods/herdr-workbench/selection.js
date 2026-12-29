// Geometry is normalized to the rendered page, independent of DPI and zoom.
export function nearest(lines, x, y) {
  let distance = Infinity, result = null;
  for (let row = 0; row < lines.length; row++) {
    const boxes = lines[row][1];
    for (let i = 0; i < boxes.length; i += 4) {
      const dx = Math.max(boxes[i] - x, 0, x - boxes[i+2]);
      const dy = Math.max(boxes[i+1] - y, 0, y - boxes[i+3]);
      const score = dx*dx + 9*dy*dy;
      if (score < distance) {
        result = { row, col: i/4, dx, dy };
        distance = score;
        if (!score) return result;
      }
    }
  }
  return result;
}

export function range(lines, anchor, end) {
  let a = anchor, b = end;
  if (a.row > b.row || (a.row === b.row && a.col > b.col)) [a, b] = [b, a];
  const rects = [], text = [];
  for (let i = a.row; i <= b.row; i++) {
    const [chars, boxes] = lines[i];
    const start = i === a.row ? a.col : 0;
    const stop = i === b.row ? b.col + 1 : chars.length;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (let j = start*4; j < stop*4; j += 4) {
      left = Math.min(left, boxes[j]); top = Math.min(top, boxes[j+1]);
      right = Math.max(right, boxes[j+2]); bottom = Math.max(bottom, boxes[j+3]);
    }
    left = Math.max(0, left); top = Math.max(0, top);
    right = Math.min(1, right); bottom = Math.min(1, bottom);
    if (right > left && bottom > top) rects.push({ left, top, width: right-left, height: bottom-top });
    text.push(chars.slice(start, stop).join(''));
  }
  return { rects, text: text.join('\n') };
}
