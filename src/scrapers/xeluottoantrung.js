const cheerio = require('cheerio');
const { inferBrand } = require('../utils/brand');

const BASE_URL = 'https://xeluottoantrung.com/';
const LIST_URL = `${BASE_URL}san-pham`;
const REQUEST_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
  'Accept-Language': 'vi,en;q=0.9'
};
const SOURCE_NAME = 'Xe Lướt Toàn Trung';
const MAX_PAGES = 100;
const PAGE_DELAY_MS = 300;
const EMPTY_SPEC_VALUE = 'Chưa cập nhật';

const cleanText = (value = '') => value.replace(/\s+/g, ' ').trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const absoluteUrl = (value = '') => {
  if (!value) return '';
  try {
    return new URL(value, BASE_URL).href;
  } catch (error) {
    return value;
  }
};

function parseCarsFromDom($) {
  const cars = [];
  $('.wap_item > .item').each((index, element) => {
    const node = $(element);
    const anchor = node.find('h3.name_sp a');
    const title = cleanText(anchor.text());
    if (!title) return;

    const slug = anchor.attr('href') || '';
    const link = absoluteUrl(slug);
    const brandInfo = inferBrand([slug, title]);

    // Slide đầu tiên của carousel là bản clone của ảnh cuối, ảnh bìa là slide đang hiển thị
    const currentImage = node.find('.img_sp [data-current="true"] img').first();
    const imgNode = currentImage.length ? currentImage : node.find('.img_sp img').first();
    const thumbnail = absoluteUrl(imgNode.attr('src') || '');

    const priceText = cleanText(node.find('.gia_sp b').text());

    const attributes = [];
    node.find('.mota ul li').each((_, li) => {
      const field = $(li);
      const label = cleanText(field.find('img').attr('alt') || 'Thông tin');
      const value = cleanText(field.clone().children('img').remove().end().text());
      if (value) {
        attributes.push({ label, value });
      }
    });

    const id = node.find('p.id_ss').attr('data-id') || slug || String(index);

    cars.push({
      id: `xeluottoantrung-${id}`,
      source: 'xeluottoantrung',
      sourceName: SOURCE_NAME,
      title,
      priceText,
      thumbnail,
      url: link,
      attributes,
      brand: brandInfo.brand,
      brandSlug: brandInfo.brandSlug
    });
  });
  return cars;
}

// Tổng số trang nằm trong payload Next.js nhúng ở HTML (dấu nháy bị escape nhiều lớp)
function parseTotalPages(html) {
  const match = html.match(/totalPages\D{1,20}(\d+)/);
  return match ? Math.min(Number(match[1]), MAX_PAGES) : null;
}

async function fetchPage(page = 1) {
  const url = page > 1 ? `${LIST_URL}?page=${page}` : LIST_URL;
  const response = await fetch(url, { headers: REQUEST_HEADERS });
  // Site trả 404 khi số trang vượt quá trang cuối
  if (page > 1 && response.status === 404) {
    return { cars: [], totalPages: null };
  }
  if (!response.ok) {
    throw new Error(`Toàn Trung trả về mã lỗi ${response.status}`);
  }

  const html = await response.text();
  return { cars: parseCarsFromDom(cheerio.load(html)), totalPages: parseTotalPages(html) };
}

async function fetchXeLuotToanTrungCars() {
  const firstPage = await fetchPage(1);
  const lastPage = firstPage.totalPages || MAX_PAGES;
  const carsById = new Map(firstPage.cars.map((car) => [car.id, car]));

  for (let page = 2; page <= lastPage; page++) {
    await sleep(PAGE_DELAY_MS);
    try {
      const { cars } = await fetchPage(page);
      const newCars = cars.filter((car) => !carsById.has(car.id));
      // Không có xe mới: đã hết trang, hoặc site bỏ qua tham số và trả lại trang cũ
      if (!newCars.length) break;
      newCars.forEach((car) => carsById.set(car.id, car));
    } catch (error) {
      console.warn(`Không thể tải trang ${page} của Toàn Trung:`, error.message);
    }
  }

  return [...carsById.values()];
}

function extractSummary($) {
  const summary = [];
  $('.right-pro-detail .mota ul li').each((_, li) => {
    const node = $(li);
    // Site gắn alt "Biển số" cho icon của năm sản xuất
    const label =
      node.attr('data-detail-spec') === 'year'
        ? 'Năm sản xuất'
        : cleanText(node.find('img').attr('alt') || 'Thông tin');
    const clone = node.clone();
    clone.find('img').remove();
    const value = cleanText(clone.text());
    if (value) {
      summary.push({ label, value });
    }
  });
  return summary;
}

function extractItems($, nodes, labelSelector, valueSelector) {
  return nodes
    .map((_, element) => ({
      label: cleanText($(element).find(labelSelector).text()),
      value: cleanText($(element).find(valueSelector).text())
    }))
    .get()
    .filter(({ label, value }) => label && value && value !== EMPTY_SPEC_VALUE);
}

function extractSections($) {
  const overview = {
    title: cleanText($('.vehicle-detail-overview__header h2').first().text()) || 'Tổng quan về xe',
    items: extractItems(
      $,
      $('.vehicle-detail-overview__item'),
      '.vehicle-detail-overview__label',
      '.vehicle-detail-overview__value'
    )
  };
  const specGroups = $('.vehicle-specs-dialog__group')
    .map((_, element) => ({
      title: cleanText($(element).find('h3').first().text()) || 'Thông tin',
      items: extractItems($, $(element).find('.vehicle-specs-dialog__item'), 'dt', 'dd')
    }))
    .get()
    .filter((section) => section.items.length);
  // Bảng thông số đã chứa toàn bộ mục tổng quan, chỉ dùng tổng quan khi thiếu bảng này
  return specGroups.length ? specGroups : [overview].filter((section) => section.items.length);
}

function extractDescription($) {
  const body = $('.vehicle-detail-description__body').first();
  // Chỉ lấy block trong cùng để không lặp nội dung của <p> nằm trong <li>
  const lines = body
    .find('p, li, h3, h4')
    .filter((_, element) => !$(element).find('p, li').length)
    .map((_, element) => cleanText($(element).text()))
    .get()
    .filter(Boolean);
  return lines.length ? lines.join('\n') : cleanText(body.text());
}

function extractGallery($) {
  const images = [];
  const seen = new Set();
  $('.album_pro .slick-slide:not(.slick-cloned) a.MagicZoom').each((_, anchor) => {
    const href = absoluteUrl($(anchor).attr('href'));
    if (href && !seen.has(href)) {
      seen.add(href);
      images.push(href);
    }
  });
  if (!images.length) {
    $('.album_pro2 img').each((_, img) => {
      const src = absoluteUrl($(img).attr('src'));
      if (src && !seen.has(src)) {
        seen.add(src);
        images.push(src);
      }
    });
  }
  return images;
}

async function fetchXeLuotToanTrungCarDetail(detailUrl) {
  const url = absoluteUrl(detailUrl);
  const response = await fetch(url, { headers: REQUEST_HEADERS });
  if (!response.ok) {
    throw new Error(`Toàn Trung trả về mã lỗi ${response.status}`);
  }

  const html = await response.text();
  const $ = cheerio.load(html);
  const title =
    cleanText($('.right-pro-detail .name_sp a').first().text()) ||
    cleanText($('h1.hidden-seoh').first().text());
  const priceText = cleanText($('.right-pro-detail .gia_sp b').first().text());
  const summary = extractSummary($);
  const sections = extractSections($);
  const branchNode = $('.dangky_ct a.c_chinhanh').first();

  const hotlineNode = $('.lienhe_ct a[href^="tel:"]').first();
  const hotlineLink = hotlineNode.attr('href') || '';
  const hotline =
    cleanText(hotlineNode.find('span').text()) || cleanText(hotlineNode.text().replace(/Hotline/i, ''));
  const contact = {
    hotline,
    hotlineLink,
    zaloUrl: absoluteUrl($('.lienhe_ct a[href*="zalo.me"]').attr('href') || ''),
    branchUrl: branchNode.attr('href') || '',
    branchLabel: cleanText(branchNode.attr('title') || branchNode.text())
  };

  return {
    source: 'xeluottoantrung',
    sourceName: SOURCE_NAME,
    url,
    title,
    priceText,
    summary,
    sections,
    description: extractDescription($),
    gallery: extractGallery($),
    contact,
    scrapedAt: new Date().toISOString()
  };
}

module.exports = { fetchXeLuotToanTrungCars, fetchXeLuotToanTrungCarDetail };
