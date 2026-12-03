import { formatLongDate } from "./format.js";

// Course completion certificates are the template PDF (exported from Canva) with three
// pieces of text written onto it. To use a new template:
//   1. In Canva, leave the name, course and date areas blank and Download → PDF Print.
//   2. Save it as public/certificates/template.pdf (only the first page is used).
//   3. Adjust the positions below until the text sits where you want it.
// Positions are fractions of the page, measured from the top-left corner, so they work
// at any page size: x 0.5 is the horizontal centre, y 0.5 the vertical middle. `y` is the
// text's baseline (the line letters sit on). `font` is either a .ttf/.otf file under
// public/certificates/fonts/ (free Google Fonts work well; keep the licence beside it) or one
// of the built-in PDF fonts: Helvetica, HelveticaBold, HelveticaOblique, TimesRoman,
// TimesRomanBold, TimesRomanItalic, TimesRomanBoldItalic, Courier, CourierBold.
// The template's text is a serif heading over Montserrat; the name is in Archivo Black.
// The date sits centred on the line below the template's "Issued on:" label.
export const CERTIFICATE_TEMPLATE = {
  file: "/certificates/template.pdf",
  fields: {
    recipientName: { x: 0.5, y: 0.445, size: 38, minSize: 16, maxWidth: 0.64, font: "/certificates/fonts/ArchivoBlack-Regular.ttf", color: "#1e375c", align: "center" },
    courseTitle: { x: 0.5, y: 0.585, size: 26, minSize: 14, maxWidth: 0.74, font: "/certificates/fonts/Alice-Regular.ttf", color: "#1b1b1b", align: "center" },
    completedOn: { x: 0.502, y: 0.705, size: 14, minSize: 10, maxWidth: 0.3, font: "/certificates/fonts/Montserrat-SemiBold.ttf", color: "#1e375c", align: "center" },
  },
};

// The text that goes into each field, from a row of the certificates table.
export function certificateFieldValues(certificate, { local = false, now = new Date() } = {}) {
  return {
    recipientName: certificate.recipient_name,
    courseTitle: certificate.course_title,
    completedOn: formatLongDate(certificateIssueDate(certificate.issued_at, { local, now }), { local }),
  };
}

// The date printed on a certificate rolls forward every year: from January 1 it shows
// January 1 of the current year. Certificates earned this year keep their real date.
// The stored issued_at never changes.
export function certificateIssueDate(issuedAt, { local = false, now = new Date() } = {}) {
  const issued = new Date(issuedAt);
  const yearStart = local ? new Date(now.getFullYear(), 0, 1) : new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
  return issued > yearStart ? issued : yearStart;
}

// Where to draw one field, in PDF points from the bottom-left corner. Long text shrinks
// (down to minSize) to fit maxWidth. `measure(text, size)` returns the text's width.
export function layoutField({ text, field, pageWidth, pageHeight, measure }) {
  const maxWidth = (field.maxWidth ?? 1) * pageWidth;
  const minSize = field.minSize ?? field.size;
  let size = field.size;
  while (size > minSize && measure(text, size) > maxWidth) size = Math.max(minSize, size - 0.5);
  const width = measure(text, size);
  const anchor = field.x * pageWidth;
  const x = field.align === "center" ? anchor - width / 2 : field.align === "right" ? anchor - width : anchor;
  return { x, y: pageHeight * (1 - field.y), size, width };
}

export function hexToRgb(hex) {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? [...value].map((digit) => digit + digit).join("") : value;
  const number = parseInt(full, 16);
  return { r: ((number >> 16) & 255) / 255, g: ((number >> 8) & 255) / 255, b: (number & 255) / 255 };
}

export function certificateFileName(certificate) {
  const slug = (text) => String(text).trim().replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `Certificate-${slug(certificate.course_code)}-${slug(certificate.recipient_name)}.pdf`;
}
