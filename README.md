# PayMatrix

## Login dan akses

Saat server dijalankan, tabel `dbo.users` dan `dbo.user_sessions` dibuat jika belum ada. Akun demo berikut ditambahkan hanya jika username belum tersedia:

| Username | Password demo | Peran |
| --- | --- | --- |
| `admin_hr` | `hr123` | HR |
| `finance` | `fin123` | FINANCE |
| `andi` | `emp123` | KARYAWAN, terhubung ke karyawan ID 1 |
| `budi` | `emp123` | KARYAWAN, terhubung ke karyawan ID 2 |
| `angela` | `emp123` | KARYAWAN, terhubung ke karyawan ID 5 |

Password disimpan sebagai hash scrypt. Ganti kredensial demo sebelum aplikasi digunakan di lingkungan bersama atau produksi.

- **HR** mengelola data karyawan dan payroll, tetapi tidak dapat menyetujui payroll.
- **FINANCE** dapat membaca periode dan rincian payroll serta menyetujui payroll.
- **KARYAWAN** hanya dapat membaca slip yang terhubung ke akun karyawannya.

Login menghasilkan token sesi dan cookie `HttpOnly` dengan masa berlaku delapan jam. Logout mencabut sesi di database. Selain menu frontend, akses setiap endpoint API dibatasi di backend.

## Auto-assign struktur gaji

HR dapat menjalankan `POST /api/struktur-gaji/assign-all` untuk membuat atau memperbarui struktur gaji standar seluruh karyawan aktif. Endpoint memilih karyawan dengan `status_karyawan = 'AKTIF'` lalu memanggil `dbo.sp_assign_struktur_gaji @p_id_karyawan = @employeeId` untuk setiap karyawan. Di frontend, gunakan tombol **Auto-assign Semua Karyawan** pada halaman Struktur Gaji. Operasi memerlukan konfirmasi sebelum dijalankan.

## Menjalankan

Pastikan SQL Server dan database yang ditentukan di `.env` tersedia, lalu jalankan:

```powershell
npm start
```

Inisialisasi akun karyawan demo mensyaratkan `dbo.karyawan` sudah memiliki ID 1, 2, dan 5.

## Revisi status karyawan dan slip

Setelah kolom `agama` dan `status_karyawan` serta komponen THR terpisah tersedia di database, jalankan `update_revisi.sql` secara manual pada `db_paymatrix` menggunakan SQL Server Management Studio atau `sqlcmd`. Skrip mengubah prosedur payroll dan view slip; skrip ini tidak dijalankan otomatis oleh aplikasi.

Payroll memasukkan karyawan berstatus `AKTIF` atau `CUTI` yang masih aktif di data master. Komponen `THR_MUSLIM` hanya dihitung untuk agama Islam dan `THR_NON_MUSLIM` untuk agama selain Islam. Portal slip menyediakan filter tahun dan bulan berdasarkan periode yang memiliki slip.

## Penerapan THR per periode

Finance dapat menerapkan THR Muslim atau Non-Muslim pada periode berstatus `DRAFT` atau `CALCULATED`. Endpoint `POST /api/payroll/apply-thr` menerima `id_periode` dan `jenis_thr` (`MUSLIM` atau `NON_MUSLIM`), lalu memilih karyawan berstatus `AKTIF` sesuai agama.

Nominal mengikuti rumus yang dipilih untuk aplikasi ini: `GAPOK` ditambah seluruh komponen penghasilan tetap aktif yang berlaku sampai akhir bulan payroll. Masa kerja dihitung dalam bulan kalender penuh sampai akhir bulan tersebut, dibatasi 12 bulan; nominal untuk masa kerja di bawah 12 bulan diprorata dengan `upah bulanan × masa kerja bulan / 12`. Komponen THR harus tersedia dengan kode yang tepat, bertipe `PENGHASILAN`, bersifat `TIDAK_TETAP`, memiliki perlakuan pajak `OBJEK_TIDAK_TERATUR`, dan tidak dikenakan BPJS.

Baris THR menggunakan tanggal efektif hari pertama pada bulan periode dan diperbarui, bukan digandakan, saat tombol ditekan ulang. Prosedur kalkulasi hanya memasukkan baris THR pada bulan dan tahun tanggal efektifnya. Jika periode sudah `CALCULATED`, hasil payroll dihitung ulang setelah penerapan; periode `DRAFT` tetap perlu dihitung oleh HR. Jalankan `update_revisi.sql` secara manual sebelum menggunakan fitur ini agar batas periode THR berlaku di database.

Perhitungan ini memakai asumsi tanggal akhir periode dan bulan kerja penuh, sesuai pilihan formula aplikasi; organisasi tetap perlu memastikan kebijakan serta penerapannya sesuai ketentuan yang berlaku. Referensi peraturan resmi: [Permenaker Nomor 6 Tahun 2016](https://peraturan.go.id/id/permenaker-no-6-tahun-2016) (tercantum berlaku pada portal peraturan pemerintah).
