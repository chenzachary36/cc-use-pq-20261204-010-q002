import { topics } from '../reviewers/credentials.mjs';

// 独立性按“可代表独立判断的范围”计算：同一方向、同一适用时期内经核实的共用
// 评阅办公室把两校合并为一个独立机构组；其余情况仍按学校编号各自独立。
// 历史记录中的 school_id 永不改写，这里只在分派、待发与复核判定时做分组。

export function activeRelations(s, topic, now) {
  return s.all(`SELECT * FROM school_relation
    WHERE topic=? AND status='confirmed' AND starts<=? AND ends>?
    ORDER BY starts,id`, topic, now, now);
}

function unionFind(ids) {
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (x) => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root);
    while (parent.get(x) !== x) {
      const next = parent.get(x);
      parent.set(x, root);
      x = next;
    }
    return root;
  };
  const union = (a, b) => {
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    parent.set(find(a), find(b));
  };
  return { parent, find, union };
}

function groupKey(members) {
  return 'indep:' + [...members].sort().join('+');
}

// 返回 Map<schoolId, { key, relationIds: string[] }>。分组按该方向当前有效的
// 全部已确认关系做并查集，因此无论传入哪些学校，同组键都稳定一致。
export function schoolGrouping(s, schoolIds, topic, now) {
  const requested = [...new Set(schoolIds)];
  const uf = unionFind(requested);
  const relations = activeRelations(s, topic, now);
  for (const relation of relations) uf.union(relation.school_a, relation.school_b);
  const components = new Map();
  for (const id of uf.parent.keys()) {
    const root = uf.find(id);
    if (!components.has(root)) components.set(root, []);
    components.get(root).push(id);
  }
  const result = new Map();
  for (const members of components.values()) {
    const key = groupKey(members);
    const memberSet = new Set(members);
    const relationIds = relations
      .filter((r) => memberSet.has(r.school_a) && memberSet.has(r.school_b))
      .map((r) => r.id);
    for (const id of members) result.set(id, { key, relationIds });
  }
  return result;
}

export function groupKeyForSchool(s, schoolId, topic, now) {
  return schoolGrouping(s, [schoolId], topic, now).get(schoolId).key;
}

export function groupCount(s, rows, topic, now, schoolField = 'school_id') {
  const grouping = schoolGrouping(s, rows.map((row) => row[schoolField]), topic, now);
  return new Set(rows.map((row) => grouping.get(row[schoolField]).key)).size;
}

export function topicLabel(topic) {
  const labels = { research: '研究', writing: '写作', presentation: '展示', experiment: '实验' };
  return labels[topic] ?? topic;
}

export function validTopic(topic) {
  return topics.includes(topic);
}
