// Границы [слева, сверху, справа, снизу] в десятитысячных долях страницы.
// После них у кадра могут идти вершины многоугольника, у текста — границы облачка.
function rectangle([left, top, right, bottom]) {
  return {
    x: left / 10000,
    y: top / 10000,
    w: (right - left) / 10000,
    h: (bottom - top) / 10000,
  };
}

function reviewedLayout([frames, text]) {
  const panels = frames.map((row) => {
    const panel = rectangle(row);
    if (row.length > 4) {
      panel.polygon = [];
      for (let i = 4; i < row.length; i += 2) {
        panel.polygon.push([row[i] / 10000, row[i + 1] / 10000]);
      }
    }
    return panel;
  });
  const dialogues = text.map((row) => {
    const box = { ...rectangle(row), detected: true };
    if (row.length > 4) box.bubble = rectangle(row.slice(4));
    return box;
  });
  return { panels, dialogues };
}

export { reviewedLayout };
