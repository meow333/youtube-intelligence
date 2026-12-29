// Only uppercase operators have special meaning. Preserve "rock and roll" as a normal search.
export function keywordKey(value) {
  return value.trim().replace(/[^\s()]+/gu, word => word === 'AND' || word === 'OR' ? word : word.toLowerCase());
}

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function term(value) {
  const text = value.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
  if (!text) invalid('Enter a keyword inside the quotes.');
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp('(?<![\\p{L}\\p{N}])' + escaped + '(?![\\p{L}\\p{N}])', 'u');
  return {
    groups: [[text.includes(' ') ? '"' + text + '"' : text]],
    test: fields => fields.some(field => pattern.test(field))
  };
}

// YouTube uses pipes for alternatives and spaces between search terms.
// Distribute OR over AND to generate one candidate query, then verify every hit.
function combine(left, right, op) {
  if (op === 'AND') return {
    groups: [...left.groups, ...right.groups],
    test: fields => left.test(fields) && right.test(fields)
  };
  if (left.groups.length * right.groups.length > 32) invalid('Too many combinations. Try a shorter search.');
  return {
    groups: left.groups.flatMap(a => right.groups.map(b => [...new Set([...a, ...b])])),
    test: fields => left.test(fields) || right.test(fields)
  };
}

export function compileQuery(input) {
  const tokens = input.match(/"[^"]*"|[()"]|[^\s()"]+/gu) || [];
  if (!tokens.some(t => t === 'AND' || t === 'OR')) return { q: input };
  if (tokens.includes('"')) invalid('Close the double quotes around your phrase.');
  let i = 0;
  function atom() {
    const token = tokens[i++];
    if (token === '(') {
      const group = expression();
      if (tokens[i++] !== ')') invalid('Close the parentheses in your search.');
      return group;
    }
    if (!token || [')','AND','OR'].includes(token)) invalid('Enter a keyword on both sides of AND or OR.');
    return term(token.startsWith('"') ? token.slice(1,-1) : token);
  }
  function conjunction() {
    let node = atom();
    while (i < tokens.length && tokens[i] !== ')' && tokens[i] !== 'OR') {
      if (tokens[i] === 'AND') i++;
      node = combine(node, atom(), 'AND');
    }
    return node;
  }
  function expression() {
    let node = conjunction();
    while (tokens[i] === 'OR') {
      i++;
      node = combine(node, conjunction(), 'OR');
    }
    return node;
  }
  const tree = expression();
  if (i !== tokens.length) invalid('Remove the extra closing parenthesis.');
  const q = tree.groups.map(group => group.join('|')).join(' ');
  if (q.length > 500) invalid('Too many combinations. Try a shorter search.');
  return {
    q,
    matches({snippet}) {
      const fields = [snippet.title, snippet.description, ...(snippet.tags || [])]
        .filter(Boolean).map(s => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' '));
      return tree.test(fields);
    }
  };
}
