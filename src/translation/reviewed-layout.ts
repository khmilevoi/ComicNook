// Границы [слева, сверху, справа, снизу] в десятитысячных долях страницы.
// После них у кадра могут идти вершины многоугольника, у текста — границы облачка.
export type Region = [
  left: number,
  top: number,
  right: number,
  bottom: number,
  ...details: number[],
];

interface Rectangle {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Panel extends Rectangle {
  polygon?: [number, number][];
}

interface Dialogue extends Rectangle {
  detected: true;
  bubble?: Rectangle;
  readingIndex?: number;
}

function rectangle([left, top, right, bottom]: number[]): Rectangle {
  return {
    x: left / 10000,
    y: top / 10000,
    w: (right - left) / 10000,
    h: (bottom - top) / 10000,
  };
}

export function reviewedLayout([frames, text]: [Region[], Region[]]) {
  const panels = frames.map((row) => {
    const panel: Panel = rectangle(row);
    if (row.length > 4) {
      panel.polygon = [];
      for (let i = 4; i < row.length; i += 2) {
        panel.polygon.push([row[i] / 10000, row[i + 1] / 10000]);
      }
    }
    return panel;
  });
  const dialogues = text.map((row) => {
    const box: Dialogue = { ...rectangle(row), detected: true };
    if (row.length > 4) box.bubble = rectangle(row.slice(4));
    return box;
  });
  return { panels, dialogues };
}
