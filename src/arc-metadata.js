function validArc(arc) {
  const label = value => typeof value === 'string' && value.length > 0 && value.trim() === value;
  return typeof arc?.id === 'string' && /^[a-z0-9][a-z0-9-]{0,80}$/.test(arc.id) &&
    label(arc.title) && (arc.order === undefined || (Number.isSafeInteger(arc.order) && arc.order > 0)) &&
    (arc.edition === undefined || label(arc.edition));
}

export { validArc };
