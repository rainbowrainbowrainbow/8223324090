'use strict';

// One blank page, ASCII only so the HTTP test harness can compare the entire response as text.
const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >>'
];
let pdf = '%PDF-1.4\n';
const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += (i + 1) + ' 0 obj\n' + body + '\nendobj\n';
    return offset;
});
const xref = pdf.length;
pdf += 'xref\n0 4\n0000000000 65535 f \n';
for (const offset of offsets) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
pdf += 'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
module.exports = Buffer.from(pdf, 'ascii');
