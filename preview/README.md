# Static previews

Builds the real interface into two folders that work without a server, to show them to someone or put them on a page.
Data comes from a temporary test server with a PayPal stand-in. Nothing can be bought or saved.

`npm run build:preview` writes

- `preview-dist/store/`: what customers see. It contains no admin code and no sample orders of other people.
- `preview-dist/studio/`: the studio admin with sample data.

The store itself never uses these folders.
