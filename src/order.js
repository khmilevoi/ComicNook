function readingOrder(series) {
  const books = new Map([
    ['New Avengers (2013)', 'N'],
    ['Avengers (2012)', 'A'],
    ['Avengers (2013)', 'A'],
    ['Infinity (2013)', 'I'],
    ['Secret Wars (2015)', 'S'],
    ['Secret Wars: Battleworld (2015)', 'B'],
  ]);
  // VerseDB's reading guide, with the Infinity crossover sequenced by Comic Book Treasury.
  // Battleworld is an optional detour between Secret Wars #5 and #6.
  const chapters = [
    ['Столкновение миров', 'N1-3 A1-4 N4 A5 N5-6'],
    ['Мир Мстителей', 'A6-13 N7 A14-17 N8'],
    ['Бесконечность', 'I1 N9 A18 I2 N10 A19 I3 A20 I4 A21 N11 I5 A22-23 I6'],
    ['После Бесконечности', 'N12-15 A24-28 N16-17'],
    ['Первородный грех', 'A29-34'],
    ['Дополнительная история', 'A34.1 A34.2'],
    ['Великое общество', 'N18-23'],
    ['Время на исходе', 'A35 N24 A36 N25 A37 N26 A38 N27 A39 N28 A40 N29 A41 N30 A42 N31-32 A43 N33 A44'],
    ['Секретные войны', 'S0-5'],
    ['Мир битв', 'B1-4'],
    ['Финал Секретных войн', 'S6-9'],
  ];
  const positions = new Map();
  for (const [chapter, ranges] of chapters) {
    for (const range of ranges.split(' ')) {
      const [first, last = first] = range.slice(1).split('-').map(Number);
      for (let no = first; no <= last; no++) {
        positions.set(range[0] + no, { rank: positions.size, chapter });
      }
    }
  }

  const unique = new Map();
  series.forEach(({ name, year, issues }, index) => {
    const label = `${name} (${year})`;
    const code = books.get(label);
    for (const [no, rawId, cover] of issues) {
      const id = String(rawId);
      if (unique.has(id)) continue;
      const { rank, chapter } = positions.get(`${code}${no}`) ??
        { rank: positions.size + index, chapter: label };
      unique.set(id, { id, title: `${name} #${no}`, series: name, year, cover, chapter, no, rank });
    }
  });
  return [...unique.values()]
    .sort((a, b) => a.rank - b.rank || a.no - b.no)
    .map(({ rank, ...issue }) => issue);
}

export { readingOrder };
