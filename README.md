# ERTV Esports League

Static site for ERTV, published with GitHub Pages. The Pages workflow deploys the `outputs/` folder.

## Online authentication and shared data

The frontend is prepared for Supabase Auth and a shared database. Complete the setup in [`outputs/ONLINE-README.md`](outputs/ONLINE-README.md): run the SQL schema, set the Supabase Project URL and publishable key in `outputs/supabase-config.js`, configure Auth redirect URLs, and add the owner account to `site_admins`.

The GitHub Pages workflow is in `.github/workflows/deploy-pages.yml`. In repository Settings → Pages, choose GitHub Actions.
