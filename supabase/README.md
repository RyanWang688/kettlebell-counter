# 账号和云端记录：接入步骤

没有填写项目信息时，网站照常使用，不显示登录入口。

1. 在 [supabase.com](https://supabase.com) 注册并新建免费项目。地区建议新加坡或东京，建好后不能更改。
2. 打开 SQL Editor，粘贴 `schema.sql` 的全部内容并运行一次。
3. 在 Authentication 的邮件模板里，把 **Confirm sign up** 和 **Magic link or OTP** 两个模板都改成显示验证码。标题可以写「壶铃训练验证码」，正文：

   ```html
   <h2>壶铃训练</h2><p>你的验证码：</p><h1>{{ .Token }}</h1><p>如果不是你在登录，请忽略这封邮件。</p>
   ```

4. 在 API Keys 里复制项目网址和 publishable key（`sb_publishable_` 开头），填进 `cloud.mjs`。这两个值可以公开。**secret key、service_role key 和数据库密码不能放进网站，也不要发给别人。**
5. 正式开放前，在 Authentication 里接入自己的邮件服务（SMTP），并调高发送上限。自带的邮件服务只能发给项目团队成员，而且每小时只有 2 封。

## 保存什么

邮箱，以及每组的完成时间、次数、目标、用时、平均节奏和节奏变化。不保存画面。每个人只能读取、添加和删除自己的记录；删除账号时，记录一起删除。

## 检查权限规则

```sh
npm install --no-save @electric-sql/pglite@0.6.4
node --test supabase/schema.test.mjs
```

免费项目连续 1 周没有人使用会暂停，需要到 Supabase 后台恢复。暂停期间训练照常进行，记录先存在本机。
