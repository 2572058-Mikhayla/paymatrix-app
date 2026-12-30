USE [db_paymatrix];
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

ALTER PROCEDURE dbo.sp_hitung_payroll_bulanan
    @p_id_periode INT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @v_status VARCHAR(20);
    DECLARE @v_period_start DATE;

    SELECT
        @v_status = status_payroll,
        @v_period_start = DATEFROMPARTS(tahun, bulan, 1)
    FROM dbo.periode_payroll
    WHERE id_periode = @p_id_periode;

    IF @v_status IS NULL
    BEGIN
        RAISERROR('Periode payroll tidak ditemukan.', 16, 1);
        RETURN;
    END;

    IF @v_status IN ('APPROVED', 'PAID', 'LOCKED')
    BEGIN
        RAISERROR('Periode payroll sudah dikunci dan tidak dapat dihitung ulang.', 16, 1);
        RETURN;
    END;

    DELETE FROM dbo.detail_payroll
    WHERE id_periode = @p_id_periode;

    INSERT INTO dbo.detail_payroll (
        id_periode,
        id_karyawan,
        total_bruto,
        dasar_pengenaan_pajak,
        kategori_ter,
        potongan_pph21,
        potongan_bpjs_karyawan,
        kontribusi_bpjs_perusahaan,
        potongan_lain,
        total_gaji_bersih
    )
    SELECT
        @p_id_periode,
        k.id_karyawan,
        ISNULL(calc.total_bruto, 0),
        ISNULL(calc.dpp, 0),
        dbo.fn_get_kategori_ter(k.status_ptkp),
        ROUND(ISNULL(calc.dpp, 0) * calc.tarif_pajak, 2),
        ROUND(
            (CASE WHEN k.status_bpjs_kesehatan = 1 THEN ISNULL(calc.dasar_bpjs, 0) * 0.01 ELSE 0 END) +
            (CASE WHEN k.status_bpjs_tk = 1 THEN ISNULL(calc.dasar_bpjs, 0) * 0.03 ELSE 0 END),
            2
        ),
        ROUND(
            (CASE WHEN k.status_bpjs_kesehatan = 1 THEN ISNULL(calc.dasar_bpjs, 0) * 0.04 ELSE 0 END) +
            (CASE WHEN k.status_bpjs_tk = 1 THEN ISNULL(calc.dasar_bpjs, 0) * 0.0624 ELSE 0 END),
            2
        ),
        ISNULL(calc.potongan_lain, 0),
        CASE
            WHEN k.metode_pajak = 'GROSS' THEN
                ISNULL(calc.total_bruto, 0)
                - ROUND(ISNULL(calc.dpp, 0) * calc.tarif_pajak, 2)
                - ROUND(
                    (CASE WHEN k.status_bpjs_kesehatan = 1 THEN ISNULL(calc.dasar_bpjs, 0) * 0.01 ELSE 0 END) +
                    (CASE WHEN k.status_bpjs_tk = 1 THEN ISNULL(calc.dasar_bpjs, 0) * 0.03 ELSE 0 END),
                    2
                )
                - ISNULL(calc.potongan_lain, 0)
            ELSE
                ISNULL(calc.total_bruto, 0)
                - ROUND(
                    (CASE WHEN k.status_bpjs_kesehatan = 1 THEN ISNULL(calc.dasar_bpjs, 0) * 0.01 ELSE 0 END) +
                    (CASE WHEN k.status_bpjs_tk = 1 THEN ISNULL(calc.dasar_bpjs, 0) * 0.03 ELSE 0 END),
                    2
                )
                - ISNULL(calc.potongan_lain, 0)
        END
    FROM dbo.karyawan AS k
    OUTER APPLY (
        SELECT
            SUM(CASE WHEN kg.jenis_komponen = 'PENGHASILAN' THEN sg.nominal ELSE 0 END) AS total_bruto,
            SUM(CASE
                WHEN kg.jenis_komponen = 'PENGHASILAN'
                    AND kg.perlakuan_pajak <> 'NON_OBJEK'
                THEN sg.nominal ELSE 0
            END) AS dpp,
            SUM(CASE WHEN kg.perlakuan_bpjs = 1 THEN sg.nominal ELSE 0 END) AS dasar_bpjs,
            SUM(CASE WHEN kg.jenis_komponen = 'POTONGAN' THEN sg.nominal ELSE 0 END) AS potongan_lain,
            CASE
                WHEN SUM(CASE
                    WHEN kg.jenis_komponen = 'PENGHASILAN'
                        AND kg.perlakuan_pajak <> 'NON_OBJEK'
                    THEN sg.nominal ELSE 0
                END) <= 5400000 THEN 0.00
                WHEN SUM(CASE
                    WHEN kg.jenis_komponen = 'PENGHASILAN'
                        AND kg.perlakuan_pajak <> 'NON_OBJEK'
                    THEN sg.nominal ELSE 0
                END) <= 10000000 THEN 0.02
                WHEN SUM(CASE
                    WHEN kg.jenis_komponen = 'PENGHASILAN'
                        AND kg.perlakuan_pajak <> 'NON_OBJEK'
                    THEN sg.nominal ELSE 0
                END) <= 15000000 THEN 0.05
                ELSE 0.09
            END AS tarif_pajak
        FROM dbo.struktur_gaji_karyawan AS sg
        INNER JOIN dbo.komponen_gaji AS kg ON sg.id_komponen = kg.id_komponen
        WHERE sg.id_karyawan = k.id_karyawan
            AND sg.is_aktif = 1
            AND (
                kg.kode_komponen NOT IN ('THR_MUSLIM', 'THR_NON_MUSLIM')
                OR (
                    kg.kode_komponen = 'THR_MUSLIM'
                    AND UPPER(LTRIM(RTRIM(k.agama))) = 'ISLAM'
                    AND sg.tanggal_efektif >= @v_period_start
                    AND sg.tanggal_efektif < DATEADD(MONTH, 1, @v_period_start)
                )
                OR (
                    kg.kode_komponen = 'THR_NON_MUSLIM'
                    AND UPPER(LTRIM(RTRIM(k.agama))) <> 'ISLAM'
                    AND sg.tanggal_efektif >= @v_period_start
                    AND sg.tanggal_efektif < DATEADD(MONTH, 1, @v_period_start)
                )
            )
    ) AS calc
    WHERE k.status_aktif = 1
        AND k.status_karyawan IN ('AKTIF', 'CUTI');

    UPDATE dbo.periode_payroll
    SET status_payroll = 'CALCULATED'
    WHERE id_periode = @p_id_periode;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

ALTER VIEW dbo.vw_laporan_slip_gaji
AS
SELECT
    pp.kode_periode,
    pp.bulan,
    pp.tahun,
    pp.status_payroll,
    sg.nomor_slip,
    sg.tanggal_terbit,
    k.nomor_induk_karyawan,
    k.nama_lengkap,
    k.agama,
    k.status_karyawan,
    d.nama_departemen,
    j.nama_jabatan,
    k.status_ptkp,
    k.metode_pajak,
    dp.total_bruto,
    dp.kategori_ter,
    dp.potongan_pph21,
    dp.potongan_bpjs_karyawan,
    dp.kontribusi_bpjs_perusahaan,
    dp.potongan_lain,
    dp.total_gaji_bersih,
    sg.catatan_slip
FROM dbo.detail_payroll AS dp
INNER JOIN dbo.periode_payroll AS pp ON dp.id_periode = pp.id_periode
INNER JOIN dbo.karyawan AS k ON dp.id_karyawan = k.id_karyawan
INNER JOIN dbo.departemen AS d ON k.id_departemen = d.id_departemen
INNER JOIN dbo.jabatan AS j ON k.id_jabatan = j.id_jabatan
LEFT JOIN dbo.slip_gaji AS sg ON dp.id_detail_payroll = sg.id_detail_payroll;
GO
