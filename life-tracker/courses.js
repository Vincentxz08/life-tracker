'use strict';
/* courses.js: the courses that a new copy of the app starts with. This file is public, like the rest of the code.
   Each line is added once, under a fixed id with a "-" in it, so all devices get the same course. What you edit or delete in the app stays that way.
   Take a line out, and the course also leaves the app where nobody changed it. */
const START_COURSES = {
  terms: [
    { id: '115-2', name: '115-2', start: null, weeks: 16 },
  ],
  courses: [
    { id: '1152-programming-3', term: '115-2', name: 'Programming 3', ilearn: '程式設計(III)' },
    { id: '1152-programming-4', term: '115-2', name: 'Programming 4', ilearn: '程式設計(IV)' },
    { id: '1152-calculus-2', term: '115-2', name: 'Calculus 2', ilearn: '微積分(二)' },
    { id: '1152-calculus-2-recitation', term: '115-2', name: 'Calculus 2 Recitation', ilearn: '微積分(二)實習' },
    { id: '1152-linear-algebra', term: '115-2', name: 'Linear Algebra', ilearn: '線性代數' },
    { id: '1152-logic-design', term: '115-2', name: 'Logic Design', ilearn: '邏輯設計' },
    { id: '1152-logic-design-lab', term: '115-2', name: 'Logic Design Lab', ilearn: '邏輯設計實習' },
    { id: '1152-general-physics-lab', term: '115-2', name: 'General Physics Lab', ilearn: '普通物理-電、磁、光實驗' },
    { id: '1152-general-english-2', term: '115-2', name: 'General English 2', ilearn: '大學基礎英文(二) 中高級' },
    { id: '1152-critical-thinking-in-chinese-2', term: '115-2', name: 'Critical Thinking in Chinese 2', ilearn: '中文思辨與表達(二)' },
    { id: '1152-pe-2', term: '115-2', name: 'PE 2', ilearn: '體育(二)' },
  ],
};

if (typeof module !== 'undefined') module.exports = { START_COURSES };
