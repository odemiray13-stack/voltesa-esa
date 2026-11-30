# VOLTESA · ESA Elektromarket E-Ticaret V1.0

Şirket içi takip paneli. Kurulumda yalnızca Trendyol bulunur. Yönetici yeni satış kanalları ekleyebilir, adlarını değiştirebilir ve kanalları pasife alabilir. Marka alanında geçici VOLTESA yazısı kullanılır.

## Yerel kullanım

Node.js 24 LTS ile proje klasöründe aşağıdaki komutları çalıştırın. Yerel kullanım ve testler için paket kurulumu gerekmez.

```sh
npm test
npm run check
npm run dev -- --demo
```

Tarayıcıda `http://127.0.0.1:8787` adresini açın. Örnek veriler bellekte tutulur. Çıkış düğmesi, örnek onaylı kullanıcıya geçer. Yöneticiye dönmek için `http://127.0.0.1:8787/?local-role=owner` adresini açın.

Boş veritabanıyla başlamak ve verileri yerelde saklamak için `npm run dev` kullanın. SQLite dosyası Git tarafından yok sayılır. Yerel sunucu yalnızca bu bilgisayardan erişilebilen adresi dinler ve deneme hesapları kullanır. Canlı Workers yapılandırmaları ayrı giriş dosyalarını kullanır ve deneme kimliklerini içermez.

## Paneli kullanma

- **Günlük Veri Girişi** ekranında tarihi seçin ve değişen kanal satırlarını tek seferde kaydedin. Bir satırın beş alanı birlikte girilir. Ciroyu TL olarak yazın. Örneğin `1250,75`.
- **Genel Bakış** bugünkü satış ve ciroyu, son yedi günlük satış grafiğini ve kanalların son ürün kayıtlarını gösterir. Kayıt olmayan günler çizelgede boş bırakılır.
- **Geçmiş Raporlar** tarih ve kanal filtresiyle en fazla 366 günü gösterir. Satış ve ciro seçili dönemde toplanır. Yüklenen, yüklenmekte olan ürün ve hedef sayıları, her kanalın bitiş tarihindeki veya önceki en son kaydından alınır. Pasif kanalların geçmişi raporlarda korunur.
- **Kampanya Merkezi** oluşturma, düzenleme, arşivleme, arşivden çıkarma ve silme işlemlerini içerir. Durum, Türkiye saatine göre başlangıç ve bitiş tarihinden hesaplanır. Bitiş günü kampanyaya dahildir. Tamamlanan kampanyalar, yönetici arşivleyene kadar ana listede kalır.
- **Proje Gelişmeleri** tarihli güncellemeleri yayınlar. **Erişim Talepleri** web ve Telegram kimliklerini ayrı ayrı onaylar veya kapatır. Onaylı hesaplar raporları, gelişmeleri, kampanyaları ve arşivi okuyabilir. Yönetim işlemlerini tek sahip hesabı yapar.
- Tema tercihi tarayıcıda saklanır. İlk açılışta cihazın teması kullanılır.

## Canlı kurulum

### Hesaplar ve yetki

| Hizmet | İşlem ve gerekli yetki |
| --- | --- |
| GitHub | Kurum veya kişisel hesapta özel depo oluşturma ve ilk gönderim yetkisi. Hazır GitHub Actions iş akışı yalnızca test çalıştırır. |
| Cloudflare | Belirlenen hesapta Worker ve D1 oluşturma, D1 şemasını uygulama ve Worker gizli değerlerini yönetme yetkisi. Zero Trust tarafında Access uygulaması ve giriş politikası yönetim yetkisi. Özel alan adı seçilirse ilgili Cloudflare alan adı ve DNS yetkisi. |
| Telegram | BotFather’da botu yöneten hesap. Bot kurulumu ve duyurular isteğe bağlıdır. |

İlk yayını, Cloudflare hesabına kendi tarayıcınızdan giriş yaparak Wrangler ile yapın. GitHub’a Cloudflare anahtarı eklemek gerekmez. Hesap girişlerini, e-posta kodlarını ve gizli değerleri ilgili hizmetin kendi ekranında veya yerel komutun gizli isteminde girin.

### 1. D1 ve ilk web Worker

```sh
npx --yes wrangler@4.161.0 login
npx --yes wrangler@4.161.0 whoami
npx --yes wrangler@4.161.0 d1 create voltesa-esa
```

Hedef Cloudflare hesabını doğrulayın. Oluşturulan D1 kimliğini `wrangler.jsonc` dosyasındaki `database_id` alanına yazın. Telegram kullanılacaksa aynı kimliği `wrangler.telegram.jsonc` dosyasına da yazın. Web ve bot aynı D1 veritabanını kullanır.

```sh
npx --yes wrangler@4.161.0 d1 migrations apply DB --remote
npx --yes wrangler@4.161.0 deploy
npx --yes wrangler@4.161.0 secret put OWNER_EMAIL
```

`OWNER_EMAIL` isteminde tek uygulama sahibinin Cloudflare Access ile giriş yapacağı kurumsal e-postayı girin. Worker, geçerli Access yapılandırması ve imzalı bir Access oturumu olmadan panel verilerini açmaz.

### 2. Cloudflare Access

1. Cloudflare Zero Trust’ı **Free** planıyla etkinleştirin. Giriş sağlayıcısı olarak e-posta tek kullanımlık PIN’i veya kurumunuzun doğrulanmış e-posta döndüren kimlik sağlayıcısını etkinleştirin.
2. Web Worker için `workers.dev` adresinde **Cloudflare Access** korumasını açın. Özel alan adı kullanıyorsanız adresi Worker’a bağlayın ve o adres için bir Access uygulaması oluşturun. İki adresi de açık bırakırsanız ikisinin de korumasını kontrol edin. Üretim önizleme adresleri Wrangler ayarlarında kapalıdır.
3. **Allow** politikasına sahip e-postasını ve talep oluşturabilecek şirket e-posta alanını veya belirli e-postaları ekleyin. Bu politika kimlerin giriş yapıp talep oluşturabileceğini belirler. Panel verileri için ikinci onay uygulama içinden verilir.
4. Access uygulamasının **Application Audience (AUD)** değerini `wrangler.jsonc` dosyasındaki `vars.ACCESS_AUD` alanına yazın. Web Worker, Cloudflare Access tarafından doğrulanan kimliği doğrudan alır. Wrangler, web arayüzü dosyalarını dağıtım sırasında Worker paketine ekler.
5. `npx --yes wrangler@4.161.0 deploy` komutuyla web Worker’ı güncelleyin. İlk girişte sahip hesabıyla yönetim menüsünü kontrol edin.

Bir ekibin sahip hesabını devretmesi gerektiğinde `OWNER_EMAIL` değerini değiştirin. Eski sahibin normal kullanıcı erişimi de kaldırılacaksa paneldeki eski hesabın durumunu ve Access politikasını kontrol edin. E-posta sahipliği kimlik doğrulamanın parçasıdır. Ayrılan kullanıcıların erişimini kapatın ve varsa e-posta adresi tekrar atanmadan önce eski onay kaydını inceleyin.

[Cloudflare Workers Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) · [E-posta PIN girişi](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/) · [Worker gizli değerleri](https://developers.cloudflare.com/workers/configuration/secrets/)

### 3. İsteğe bağlı Telegram

1. BotFather’da şirket botunu oluşturun veya mevcut botu seçin. İsterseniz botun gruplara eklenmesini BotFather’dan kapatın. Uygulama yalnızca botla yapılan bire bir sohbetleri işler.
2. İkinci yapılandırmanın D1 kimliğini web Worker ile eşleştirin ve aşağıdaki komutları çalıştırın. İki değeri de etkileşimli gizli istemlere girin. Webhook anahtarı için parola yöneticisinde rastgele 32 veya daha fazla URL güvenli karakter oluşturun.
   
   ```sh
   npx --yes wrangler@4.161.0 deploy --config wrangler.telegram.jsonc
   npx --yes wrangler@4.161.0 secret put TELEGRAM_BOT_TOKEN --config wrangler.telegram.jsonc
   npx --yes wrangler@4.161.0 secret put TELEGRAM_WEBHOOK_SECRET --config wrangler.telegram.jsonc
   ```
3. Bot Worker adresini verilen komuta ekleyin. Araç token ve aynı webhook anahtarını tekrar gizli olarak ister.
   
   ```sh
   node scripts/set-telegram-webhook.mjs https://BOT-WORKER/telegram/webhook
   ```
4. Telegram’ın webhook’a ulaşabilmesi için bot Worker adresini Access’in tarayıcı girişine bağlamayın. Hesap çapında Access kullanıyorsanız bot için ayrı adres/politika yapılandırın. Webhook doğrulama anahtarı bot endpoint’ini korur. Web paneli kendi Access uygulamasıyla korunmaya devam eder.
5. Botla bire bir sohbette `/start` yazın. Yönetim panelinden talebi onaylayıp `/ozet` ve `/kampanyalar` komutlarını deneyin. Ardından `wrangler.jsonc` içinde `TELEGRAM_ENABLED` değerini `"true"` yapıp web Worker’ı yeniden dağıtın.

Bir kampanyayı oluştururken duyuru seçilirse yayın anında onaylı Telegram hesapları kuyruğa alınır. Kuyruk dakikada en fazla altı gönderim dener ve geçici hataları yeniden dener. Arşiv, silme ve erişim iptali sıradaki gönderimleri iptal eder. Teslimi Telegram tarafında tamamlanmış iletiler geri alınmaz. Telegram’ın yanıtı kaybolursa yeniden denemede aynı mesajın ikinci kez ulaşması mümkündür. Başarısız gönderim sayısı kampanya ekranında görünür.

[Telegram Bot API](https://core.telegram.org/bots/api#setwebhook) · [Telegram BotFather ve bot ayarları](https://core.telegram.org/bots/features#botfather)

### 4. GitHub ve ilk canlı kontrol

Projeyi kurum hesabındaki özel depoya ekleyin. `.github/workflows/ci.yml` gönderim ve çekme isteğinde kontrolleri çalıştırır. Wrangler yapılandırmalarında sadece ortam tanımları bulunmalıdır. Token, PIN, SQLite dosyası, D1 yedeği ve kullanıcı listesi depoya eklenmez.

Canlı kontrolde sahip oturumuyla ilk Trendyol kaydını girin. Ayrı bir tarayıcı profilinde test hesabından erişim isteyin, onaylayın ve raporlarla kampanyanın göründüğünü doğrulayın. Test hesabıyla yönetim sayfalarının kapalı olduğunu kontrol edin. Ardından erişimini kaldırın ve verilerin tekrar açılamadığını kontrol edin. Telegram etkinse önce bir test hesabını onaylayın ve zararsız bir test kampanyasıyla tek alıcıya teslimi doğrulayın.

Yayın öncesinde saklanması gereken veri varsa şema güncellemesinden önce D1 yedeği alın. Örneğin `npx --yes wrangler@4.161.0 d1 export DB --remote --output backups/voltesa.sql`. Önce `backups` klasörünü oluşturun. D1 yedekleri iş verisi ve erişim kayıtları içerir. Bunları özel ve şifreli bir konumda saklayın.

[D1 şema güncellemeleri](https://developers.cloudflare.com/d1/reference/migrations/) · [D1 komutları ve dışa aktarma](https://developers.cloudflare.com/d1/wrangler-commands/) · [GitHub Actions kullanımı](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

## Ücretsiz kullanım hedefi

- **Workers Free** hesap başına günde 100.000 istek. **D1 Free** günde 5 milyon okunan satır, 100.000 yazılan satır ve hesapta toplam 5 GB depolama sağlar. Tek D1 veritabanı için Free sınırı 500 MB. Uygulama 100 kanal satırına kadar toplu kayıt ve sayfalı listeler kullanır. Kota hesabın diğer uygulamalarıyla paylaşılır. [Workers sınırları](https://developers.cloudflare.com/workers/platform/limits/) · [D1 fiyatlandırma](https://developers.cloudflare.com/d1/platform/pricing/) · [D1 sınırları](https://developers.cloudflare.com/d1/platform/limits/)
- **Cloudflare Zero Trust Free** 50 kullanıcıya kadar. **GitHub Free** özel depo ve hesap başına aylık 2.000 standart GitHub Actions dakikası içerir. Telegram için normal Bot API gönderim hızı kullanılır. [Cloudflare Zero Trust planları](https://www.cloudflare.com/plans/zero-trust-services/) · [GitHub Actions kotaları](https://docs.github.com/en/billing/concepts/product-billing/github-actions) · [Telegram hız sınırları](https://core.telegram.org/bots/faq#my-bot-is-hitting-limits-how-do-i-avoid-this)

## Proje yapısı

- `public/` Türkçe web arayüzü.
- `src/worker.js` Cloudflare Worker girişi, `src/app.js` web API’si ve rol kontrolü, `src/auth.js` Access kimlik doğrulaması.
- `src/bot.js` bot webhook’u ve duyuru kuyruğu.
- `migrations/` paylaşılan D1 veritabanı şeması.
- `local/` yerel önizleme ve SQLite uyarlayıcısı. `test/` erişim, raporlama, kampanya ve Telegram senaryoları.
