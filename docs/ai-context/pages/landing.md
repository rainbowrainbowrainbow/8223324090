# Page: Public Landing

## Route / Location

- Routes: `/landing`
- Static files: `landing/index.html`, `landing/script.js`, `landing/style.css`
- Removed: the manager guide and sales deck; their old URLs answer 404.

## Purpose

Public marketing page outside the authenticated CRM shell.

## Primary Entities

- Public lead/demo request

## Visible UI

- Public landing content.

## Available User Actions

- View public content.
- Submit demo/landing lead where implemented.

## Data Sources

- `routes/landing.js`

## Related Files

- `landing/index.html`
- `landing/script.js`
- `routes/landing.js`

## Assistant Context

On public landing pages, do not assume authenticated CRM state or internal entities unless explicitly provided.
