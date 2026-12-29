// Use the same native codecs as sharp. Originals and cache hits need no decoder.
use super::Variant;
use libloading::Library;
use std::{
    ffi::{c_char, c_void},
    io, ptr,
    sync::OnceLock,
};

type Image = *mut c_void;
type Thumbnail = unsafe extern "C" fn(*const u8, usize, *mut Image, i32, ...) -> i32;
type Save = unsafe extern "C" fn(Image, *const c_char, *mut *mut u8, *mut usize, ...) -> i32;
type Release = unsafe extern "C" fn(*mut c_void);

fn library() -> io::Result<&'static Library> {
    static LIB: OnceLock<Result<Library, String>> = OnceLock::new();
    // SAFETY: trusted native dependency from the dynamic loader's search path.
    // Hold the library for process lifetime, including its worker threads.
    LIB.get_or_init(|| unsafe {
        let lib = Library::new("libvips-cpp.so.8.18.7").map_err(|e| e.to_string())?;
        let init = lib
            .get::<unsafe extern "C" fn(*const c_char) -> i32>(b"vips_init")
            .map_err(|e| e.to_string())?;
        if init(c"yanemedia".as_ptr()) != 0 {
            return Err("vips_init failed".into());
        }
        lib.get::<unsafe extern "C" fn(i32)>(b"vips_cache_set_max")
            .map_err(|e| e.to_string())?(0);
        Ok(lib)
    })
    .as_ref()
    .map_err(|e| io::Error::other(e.clone()))
}

pub(super) fn encode(v: &Variant, bytes: &[u8]) -> io::Result<Vec<u8>> {
    convert(v, bytes, Fit::Catalog)
}
pub(crate) fn external(bytes: &[u8], width: i32) -> io::Result<Vec<u8>> {
    convert(
        &Variant {
            width,
            height: width * 2,
            suffix: String::new(),
            encoding: c".webp[Q=78,effort=2,keep=none]",
        },
        bytes,
        Fit::Inside,
    )
}
pub(crate) fn pixels(bytes: &[u8]) -> io::Result<i64> {
    let (w, h) = dimensions(bytes)?;
    Ok(i64::from(w) * i64::from(h))
}

pub(crate) fn normalize(bytes: &[u8], width: i32, height: i32) -> io::Result<(Vec<u8>, i32, i32)> {
    if pixels(bytes)? > 268402689 {
        return Err(io::Error::other("image too large"));
    }
    let data = convert(
        &Variant {
            width,
            height,
            suffix: String::new(),
            encoding: c".webp[Q=82,effort=4,smart-subsample=true,keep=none]",
        },
        bytes,
        Fit::Inside,
    )?;
    let (w, h) = dimensions(&data)?;
    Ok((data, w, h))
}

fn dimensions(bytes: &[u8]) -> io::Result<(i32, i32)> {
    let lib = library()?;
    // SAFETY: inspect the header while the borrowed buffer is alive, then release the image.
    unsafe {
        type Load = unsafe extern "C" fn(*const u8, usize, *const c_char, ...) -> Image;
        type Dimension = unsafe extern "C" fn(Image) -> i32;
        let load = lib
            .get::<Load>(b"vips_image_new_from_buffer")
            .map_err(io::Error::other)?;
        let width = lib
            .get::<Dimension>(b"vips_image_get_width")
            .map_err(io::Error::other)?;
        let height = lib
            .get::<Dimension>(b"vips_image_get_height")
            .map_err(io::Error::other)?;
        let unref = lib
            .get::<Release>(b"g_object_unref")
            .map_err(io::Error::other)?;
        let image = load(
            bytes.as_ptr(),
            bytes.len(),
            c"".as_ptr(),
            ptr::null::<c_char>(),
        );
        if image.is_null() {
            lib.get::<unsafe extern "C" fn()>(b"vips_error_clear")
                .map_err(io::Error::other)?();
            return Err(io::Error::other("invalid image"));
        }
        let count = (width(image), height(image));
        unref(image);
        Ok(count)
    }
}
enum Fit {
    Catalog,
    Inside,
    Avatar,
}

pub(crate) fn avatar(bytes: &[u8]) -> io::Result<Vec<u8>> {
    if !(1..=40_000_000).contains(&pixels(bytes)?) {
        return Err(io::Error::other("invalid dimensions"));
    }
    let data = convert(
        &Variant {
            width: 512,
            height: 512,
            suffix: String::new(),
            encoding: c".webp[Q=82,effort=4,smart-subsample=true,keep=none]",
        },
        bytes,
        Fit::Avatar,
    )?;
    if dimensions(&data)? != (512, 512) {
        return Err(io::Error::other("invalid avatar"));
    }
    Ok(data)
}

fn convert(v: &Variant, bytes: &[u8], fit: Fit) -> io::Result<Vec<u8>> {
    let lib = library()?;
    // SAFETY: libvips 8.18 C signatures. Both option lists end in NULL.
    // The borrowed input stays alive until evaluation and image release.
    unsafe {
        let thumbnail = lib
            .get::<Thumbnail>(b"vips_thumbnail_buffer")
            .map_err(io::Error::other)?;
        let save = lib
            .get::<Save>(b"vips_image_write_to_buffer")
            .map_err(io::Error::other)?;
        let unref = lib
            .get::<Release>(b"g_object_unref")
            .map_err(io::Error::other)?;
        let free = lib.get::<Release>(b"g_free").map_err(io::Error::other)?;
        let clear = lib
            .get::<unsafe extern "C" fn()>(b"vips_error_clear")
            .map_err(io::Error::other)?;
        let mut image = ptr::null_mut();
        let end = ptr::null::<c_char>();
        let rotate = !matches!(fit, Fit::Catalog);
        let status = if matches!(fit, Fit::Avatar) {
            thumbnail(
                bytes.as_ptr(),
                bytes.len(),
                &mut image,
                v.width,
                c"height".as_ptr(),
                v.height,
                c"crop".as_ptr(),
                1, // VIPS_INTERESTING_CENTRE
                c"fail-on".as_ptr(),
                2, // VIPS_FAIL_ON_ERROR
                end,
            )
        } else if bytes.starts_with(&[0xff, 0xd8]) {
            // sharp uses libjpeg's discrete DCT shrink before the final resize.
            // vips_thumbnail_buffer chooses a different factor for e.g. 6:1.
            type Load = unsafe extern "C" fn(*const u8, usize, *mut Image, ...) -> i32;
            type Dimension = unsafe extern "C" fn(Image) -> i32;
            type Resize = unsafe extern "C" fn(Image, *mut Image, i32, ...) -> i32;
            let load = lib
                .get::<Load>(b"vips_jpegload_buffer")
                .map_err(io::Error::other)?;
            let width = lib
                .get::<Dimension>(b"vips_image_get_width")
                .map_err(io::Error::other)?;
            let height = lib
                .get::<Dimension>(b"vips_image_get_height")
                .map_err(io::Error::other)?;
            let swap = lib
                .get::<Dimension>(b"vips_image_get_orientation_swap")
                .map_err(io::Error::other)?;
            let resize = lib
                .get::<Resize>(b"vips_thumbnail_image")
                .map_err(io::Error::other)?;
            let mut input = ptr::null_mut();
            let decode = |input: &mut Image, factor: i32| {
                load(
                    bytes.as_ptr(),
                    bytes.len(),
                    input,
                    c"access".as_ptr(),
                    1, // VIPS_ACCESS_SEQUENTIAL, as in sharp (affects odd JPEG sizes)
                    c"shrink".as_ptr(),
                    factor,
                    c"fail-on".as_ptr(),
                    3,
                    end,
                )
            };
            if decode(&mut input, 1) != 0 {
                clear();
                return Err(io::Error::other("invalid JPEG header"));
            }
            // DCT shrink happens before EXIF autorotation. Compare the target
            // with the dimensions the thumbnail will have after rotation.
            let (w, h) = if rotate && swap(input) != 0 {
                (height(input), width(input))
            } else {
                (width(input), height(input))
            };
            let ratio = (w / v.width).max(h / v.height);
            let factor = match ratio {
                9.. => 8,
                5..=8 => 4,
                3..=4 => 2,
                _ => 1,
            };
            if factor > 1 {
                unref(input);
                input = ptr::null_mut();
                if decode(&mut input, factor) != 0 {
                    clear();
                    return Err(io::Error::other("invalid JPEG"));
                }
            }
            let result = resize(
                input,
                &mut image,
                v.width,
                c"height".as_ptr(),
                v.height,
                c"size".as_ptr(),
                2,
                c"no-rotate".as_ptr(),
                i32::from(!rotate),
                end,
            );
            unref(input);
            result
        } else {
            thumbnail(
                bytes.as_ptr(),
                bytes.len(),
                &mut image,
                v.width,
                c"height".as_ptr(),
                v.height,
                c"size".as_ptr(),
                2, // VIPS_SIZE_DOWN
                c"no-rotate".as_ptr(),
                i32::from(!rotate),
                c"fail-on".as_ptr(),
                3,
                end,
            )
        };
        if status != 0 {
            clear();
            return Err(io::Error::other("invalid source image"));
        }
        let mut output = ptr::null_mut();
        let mut len = 0;
        let result = save(image, v.encoding.as_ptr(), &mut output, &mut len, end);
        unref(image);
        if result != 0 {
            clear();
            return Err(io::Error::other("image encoding failed"));
        }
        let bytes = std::slice::from_raw_parts(output, len).to_vec();
        free(output.cast());
        Ok(bytes)
    }
}
