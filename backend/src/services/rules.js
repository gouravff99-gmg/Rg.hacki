// Deterministic road-sector Rule Engine. Separate from RAG (which only retrieves text) and from the LLMs (which only
// recommend). It validates category, road ownership -> department, priority and SLA using configured rules
// (src/rules/road_rules.json, demo configuration) plus the existing database rules (categories, sla_policies).
import fs from 'node:fs';
import path from 'node:path';
import { db, now, ESCALATION_POLICY_LABEL } from '../db.js';
import { config } from '../config.js';
import { SAFETY_WORDS } from './drafter.js';

export const RULES = JSON.parse(fs.readFileSync(path.join(config.root, 'src', 'rules', 'road_rules.json'), 'utf8'));
export const ROAD_TYPES = Object.keys(RULES.road_types);
const RANK = { low: 1, medium: 2, high: 3, critical: 4 };
const BY_RANK = ['', 'low', 'medium', 'high', 'critical'];
const hits = (text, words) => words.filter((w) => text.includes(w.toLowerCase()));

/** Idempotent: adds the road-ownership departments the routing rules point at (never edits existing rows). */
export function ensureRuleDepartments() {
  let added = 0;
  for (const [name, code, desc] of RULES.departments) {
    if (db.prepare('SELECT 1 FROM departments WHERE code = ? OR name = ?').get(code, name)) continue;
    db.prepare('INSERT INTO departments (name, code, description, created_at) VALUES (?, ?, ?, ?)').run(name, code, desc, now());
    added++;
  }
  return added;
}

/**
 * input: { text, damage_category, visual_severity, visual_safety_risk, road_type, ai_priority, category, engine }
 * Returns the validated decision plus every rule applied, so officials can see why.
 */
export function evaluate(input) {
  const text = String(input.text || '').toLowerCase();
  const applied = [];
  const review = [];

  // 1. Issue mapping (vision / chosen damage type -> internal issue + complaint category).
  const issue = RULES.issue_map[input.damage_category] || null;
  if (issue) applied.push(`ISSUE_MAP: ${input.damage_category} -> ${issue.issue_type} / ${issue.rule_class}`);
  if (issue?.rule_class === 'REQUIRES_REVIEW') review.push(issue.issue_type === 'UNCLEAR' ? 'Photo unclear or not of a road: a better photograph is needed' : 'Photo shows no visible damage, but a problem was reported');
  const ruleCategory = issue?.category_slug ? db.prepare('SELECT id, name, slug, default_department_id FROM categories WHERE slug = ? AND active = 1').get(issue.category_slug) : null;
  const aiCategory = input.category || null; // { id, name, slug, default_department_id } chosen by the LLM / local drafter
  if (ruleCategory && aiCategory && ruleCategory.id !== aiCategory.id) review.push(`AI category (${aiCategory.name}) differs from the rule category (${ruleCategory.name})`);
  const category = ruleCategory || aiCategory;
  const roadSector = !!ruleCategory || aiCategory?.slug === 'roads-and-potholes';
  if (ruleCategory) applied.push(`CATEGORY: ${ruleCategory.name} (from damage type)`);

  // 2. Department. Road sector: road ownership -> department; unknown ownership is never guessed.
  //    Other civic issues keep the existing category -> default department rule.
  const roadType = ROAD_TYPES.includes(input.road_type) ? input.road_type : 'unknown';
  let dept = null, status;
  if (!roadSector) {
    dept = category?.default_department_id ? db.prepare('SELECT id, name, code FROM departments WHERE id = ?').get(category.default_department_id) : null;
    status = dept ? 'CATEGORY_DEFAULT' : 'PENDING_ADMIN_ASSIGNMENT';
    applied.push(`CATEGORY_DEPARTMENT: ${category?.name || 'none'} -> ${dept?.name || 'administrator decides'}`);
  } else {
    const code = RULES.road_types[roadType].department_code;
    // Drainage issues on city roads go to the drainage department (existing category rule); other roads keep the road owner.
    dept = issue?.rule_class === 'DRAINAGE_ISSUE' && roadType === 'municipal_road' && ruleCategory?.default_department_id
      ? db.prepare('SELECT id, name, code FROM departments WHERE id = ?').get(ruleCategory.default_department_id)
      : code ? db.prepare('SELECT id, name, code FROM departments WHERE code = ?').get(code) : null;
    status = dept ? 'ASSIGNED_BY_RULE' : 'PENDING_JURISDICTION_REVIEW';
    applied.push(`ROAD_OWNERSHIP: ${RULES.road_types[roadType].label} -> ${dept ? dept.name : 'PENDING_JURISDICTION_REVIEW'}`);
    if (!dept) review.push('Road ownership unknown: jurisdiction must be confirmed by an official');
  }
  const jurisdiction = { status, department_id: dept?.id ?? null, department_name: dept?.name ?? null, department_code: dept?.code ?? null };

  // 3. Priority from evidence (visual severity, reported danger, access impact) - never from model confidence alone.
  const basis = [];
  let rank = 0;
  const vis = RULES.visual_severity_priority[input.visual_severity];
  if (vis) { rank = Math.max(rank, RANK[vis]); basis.push(`Visual severity ${input.visual_severity} -> ${vis}`); }
  const crit = hits(text, RULES.critical_words);
  if (crit.length) { rank = RANK.critical; basis.push(`Citizen reports danger to people: ${crit.join(', ')} -> critical`); }
  const safety = hits(text, SAFETY_WORDS).filter((w) => !crit.includes(w));
  if (safety.length && rank < RANK.high) { rank = RANK.high; basis.push(`Safety words: ${safety.join(', ')} -> high`); }
  const access = hits(text, RULES.blocked_access_words);
  if (access.length && rank < RANK.high) { rank = RANK.high; basis.push(`Access/traffic impact reported: ${access.join(', ')} -> high`); }
  if (input.visual_safety_risk === 'high' && rank < RANK.high) { rank = RANK.high; basis.push('Photo shows a high safety risk for road users -> high'); }
  const ai = RANK[input.ai_priority] ? input.ai_priority : null;
  if (!rank && ai) { rank = Math.min(RANK[ai], RANK.high); basis.push(`No rule evidence; AI suggestion ${ai}${RANK[ai] > RANK.high ? ' capped at high (critical needs reported danger)' : ''}`); }
  if (!rank) { rank = RANK.medium; basis.push('No evidence; default medium'); }
  const priority = BY_RANK[rank];
  if (ai && Math.abs(RANK[ai] - rank) >= 2) review.push(`AI priority (${ai}) conflicts with rule priority (${priority})`);
  applied.push(`PRIORITY: ${priority}`);

  // 4. SLA from the configured table (demo values; not an official deadline).
  const hours = db.prepare('SELECT hours FROM sla_policies WHERE priority = ?').get(priority)?.hours ?? null;
  applied.push(`SLA: ${priority} -> ${hours ?? '?'} h (demo configuration)`);
  if (input.engine === 'local') review.push('AI providers unavailable: decision made by rules only');

  return {
    issue_type: issue?.issue_type || null, rule_class: issue?.rule_class || null,
    road_sector: roadSector, category_id: category?.id ?? null, category_name: category?.name ?? null,
    road_type: roadType, road_type_label: RULES.road_types[roadType].label,
    jurisdiction, priority, priority_basis: basis,
    safety_risk: { reported_by_citizen: [...crit, ...safety, ...access.filter((w) => !['bus stand', 'bus stop', 'ಬಸ್ ನಿಲ್ದಾಣ', 'बस स्टैंड'].includes(w))], visible_in_photo: input.visual_safety_risk || null },
    sla: { hours, is_demo_configuration: true, label: 'Demo SLA configuration (not an official deadline)' },
    escalation_policy_label: ESCALATION_POLICY_LABEL,
    manual_review: review.length > 0, review_reasons: review, applied_rules: applied,
    is_demo_configuration: RULES.is_demo_configuration,
  };
}
