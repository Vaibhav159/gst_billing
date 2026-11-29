"""AI import still decodes every kind of bill photo after a Pillow upgrade.

``AIInvoiceProcessor._normalize_image`` is the one place that hands uploaded
bytes to Pillow, and for iPhone photos to pillow-heif's libheif. Security
releases of either can change decoding, so these tests pin what the shop
relies on: each format the doors take comes out as an RGB JPEG of the right
size, and bytes that aren't one of them get a clear error rather than a crash.
"""

import io

from django.test import SimpleTestCase
from PIL import Image

from billing.utils import AIInvoiceProcessingError, AIInvoiceProcessor


def encode(img, fmt, **options):
    buf = io.BytesIO()
    img.save(buf, format=fmt, **options)
    return buf.getvalue()


class PhotoDecodingTests(SimpleTestCase):
    def assert_rgb_jpeg(self, data, size):
        out = Image.open(io.BytesIO(data))
        self.assertEqual(out.format, "JPEG")
        self.assertEqual(out.mode, "RGB")
        self.assertEqual(out.size, size)

    def test_each_format_comes_out_as_an_rgb_jpeg(self):
        # CMYK scans, greyscale and transparent PNGs all go through convert("RGB").
        cases = [
            ("JPEG", "RGB", "image/jpeg"),
            ("JPEG", "CMYK", "image/jpeg"),
            ("PNG", "RGBA", "image/png"),
            ("PNG", "L", "image/png"),
            ("WEBP", "RGB", "image/webp"),
        ]
        for fmt, mode, mime in cases:
            with self.subTest(format=fmt, mode=mode):
                photo = encode(Image.new(mode, (120, 80)), fmt)
                data, out_mime = AIInvoiceProcessor._normalize_image(photo, mime)
                self.assertEqual(out_mime, "image/jpeg")
                self.assert_rgb_jpeg(data, (120, 80))

    def test_an_iphone_heic_photo_is_decoded(self):
        # billing.utils registers pillow-heif's opener, which also lets Pillow write HEIF.
        photo = encode(Image.new("RGB", (64, 48), (200, 30, 30)), "HEIF", quality=90)
        data, out_mime = AIInvoiceProcessor._normalize_image(photo, "image/heic")
        self.assertEqual(out_mime, "image/jpeg")
        self.assert_rgb_jpeg(data, (64, 48))

    def test_a_large_photo_is_scaled_down_to_the_longest_side_limit(self):
        limit = AIInvoiceProcessor.MAX_IMAGE_DIM
        photo = encode(Image.new("RGB", (limit * 2, limit), "white"), "JPEG")
        data, _ = AIInvoiceProcessor._normalize_image(photo, "image/jpeg")
        self.assert_rgb_jpeg(data, (limit, limit // 2))

    # The words a file that won't open gets (P2-G4), in place of "Could not decode image".
    UNOPENABLE = "This file couldn't be opened. Upload a photo (JPEG, PNG, HEIC, WebP) or a PDF."

    def test_bytes_that_are_not_an_image_get_a_clear_error(self):
        with self.assertRaisesMessage(AIInvoiceProcessingError, self.UNOPENABLE):
            AIInvoiceProcessor._normalize_image(b"not an image", "image/jpeg")

    def test_a_tiff_is_refused_in_the_same_words(self):
        # An upload opens only as a kind the doors take, JPEG, PNG, WebP or HEIF, whatever its type says (full review
        # of PR 2, R2-S2); no door takes a TIFF.
        photo = encode(Image.new("RGB", (120, 80)), "TIFF")
        with self.assertRaisesMessage(AIInvoiceProcessingError, self.UNOPENABLE):
            AIInvoiceProcessor._normalize_image(photo, "image/tiff")
