# Публикация и подключение ERTV Online

GitHub Pages разместит сам сайт, а Supabase обеспечит регистрацию, общий просмотр команд/матчей/турниров и персональные прогнозы.

## Перенести текущие команды и турниры

Перед переключением скачайте данные из текущего браузера: откройте сайт, нажмите кнопку аккаунта и выберите **СКАЧАТЬ ДАННЫЕ ЛИГИ**. После публикации войдите владельцем и импортируйте этот JSON-файл через ту же панель. Это перенесёт команды, матчи, турниры и ваши прогнозы.

## Подключить Supabase

1. Проект ERTV уже создан: `https://xlxcqeqvqqduihsbizzb.supabase.co`.
2. В **SQL Editor** выполните целиком `outputs/supabase-schema.sql`.
3. В **Authentication → URL Configuration** позже добавьте адрес GitHub Pages в Site URL и Redirect URLs.
4. В **Project Settings → API** скопируйте Project URL и publishable/anon key в `outputs/supabase-config.js`.
5. Не публикуйте `service_role` key. В браузере используется только publishable/anon key с RLS-политиками.

## Опубликовать через GitHub Pages

Workflow `.github/workflows/deploy-pages.yml` автоматически публикует папку `outputs`.

1. Создайте пустой репозиторий GitHub и загрузите в его корень файлы проекта, включая `outputs` и `.github/workflows/deploy-pages.yml`.
2. В репозитории откройте **Settings → Pages** и выберите **GitHub Actions**.
3. Дождитесь успешного workflow **Publish ERTV to GitHub Pages**; GitHub покажет публичную ссылку.
4. Внесите Pages URL в Supabase **Authentication → URL Configuration**.

## Назначить себя владельцем

После публикации зарегистрируйте свой аккаунт на сайте. Затем выполните в Supabase SQL Editor, заменив почту на адрес регистрации:

```sql
insert into public.site_admins (user_id)
select id from auth.users where email = 'ВАША_ПОЧТА@example.com'
on conflict (user_id) do nothing;
```

Выйдите и войдите снова. Только назначенный владелец сможет менять команды, матчи и турниры; посетители смогут смотреть данные и делать личные прогнозы. Если экспортировали данные из прежней версии, импортируйте JSON через панель аккаунта.

Пока `outputs/supabase-config.js` содержит шаблонные значения, сайт остаётся в локальном режиме просмотра, а авторизация отключена.
