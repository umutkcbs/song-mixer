# Mikser

İki şarkıyı vokal, davul, bas ve diğer çalgılara ayırır, sonra birini diğerinin üstüne mixler. Her şey bu bilgisayarda çalışır, şarkılar dışarı gönderilmez.

**Başlatmak için** `baslat.bat` dosyasına çift tıkla. Tarayıcıda http://localhost:5179 açılır. Açılan siyah pencereyi kapatınca uygulama da kapanır.

## Parçalarla çalışmak

Dalga formunda bir yere tıkla ve **Böl**'e bas (`S`). Parçayı tıklayarak seç, sonra sürükle, `Ctrl+C` / `Ctrl+X` / `Ctrl+V` ile kopyala, kes, yapıştır ya da `Delete` ile sil. Sağ tık bütün seçenekleri gösterir. Bir parça, şarkının dört kanalını birlikte taşır. Üst üste gelen parçalarda son konan kazanır. Taşıma serbesttir, yakınlaştıkça hassaslaşır. Parçaların vuruşlara oturması için **Hizala**'dan Vuruş ya da Ölçü'yü seç.

Her şarkının BPM kutusu yalnızca o şarkının hızını değiştirir, en üstteki mix BPM ikisini birlikte değiştirir. Ayrı hızdaki şarkıların vuruşları üst üste gelmez; yeniden oturtmak için `···` menüsünden **Hızı mix temposuna eşitle**'yi seç.

Bir şarkının temposu yanlış bulunduysa `···` menüsünden **Tempo ve tonu yeniden algıla**'yı ya da **Algılanan tempoyu düzelt**'i seç.

## Parçayı kendi satırına ayırmak

Bir parçayı seçip **Yeni satır** düğmesine bas (`Y`). Parça, şarkının hemen altında kendi satırına çıkar (A2, A3 gibi) ve ayrı bir şarkı gibi kendi hızı, tonu, sesi ve kanallarıyla ayarlanır. Aynı anda en çok altı ek satır açılabilir. Geri almak için satırın `···` menüsünden **Şarkının satırına geri koy**'u seç.

## Ses eğrisi

Bir kanalın sesini şarkı boyunca değiştirmek için **Ses eğrisi** düğmesine bas (`E`). Kanalın satırına tıklayınca nokta eklenir, sürükleyince taşınır; satırın üstü %150, kesik çizgi %100, altı sessizdir. Sağ tıkla iki nokta arasındaki geçişi yumuşak, düz ya da keskin yap. Eğri parçaya bağlıdır: parçayla taşınır, kopyalanır ve bölünür.

## Gerekenler

- Windows, Python 3.10 ve rubberband destekli ffmpeg (gyan.dev'deki "full" sürümü).
- NVIDIA ekran kartı varsa şarkı başına yarım dakika kadar sürer. Yoksa işlemciyle ve daha hafif modelle çalışır: çok daha yavaştır.
- İlk şarkıda ayırma ve vuruş modelleri bir kez indirilir (yaklaşık 400 MB).

## Dosyalar

| Yer | İş |
| --- | --- |
| `engine.py` | Ses okuma, ayırma (Demucs), vuruş (Beat This!) ve ton bulma, hız ve ton değiştirme (Rubber Band) |
| `server.py` | Şarkı kitaplığı, iş kuyruğu ve yerel API |
| `web/js/model.js` | Otomatik eşleme (tempo, ton, ses düzeyi, yer) ve parça hesapları |
| `web/js/clips.js` | Parça seçme, bölme, kesme, kopyalama, yapıştırma ve silme |
| `web/js/curves.js` | Kanalların ses eğrisi: noktalar, geçişler ve çizim |
| `web/js/player.js` | Çalma ve dışa aktarma |
| `web/js/view.js` | Zaman çizelgesi |
| `data/` | Ayrılmış şarkılar. Bir şarkı 4 dakika için 120 MB kadar yer kaplar. `data/cache` güvenle silinebilir |

Telifli şarkılarla yapılan mixleri yayınlamak için hak sahiplerinden izin gerekir.
