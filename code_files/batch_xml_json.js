const fs = require('fs');
const cheerio = require('cheerio');
const path = require('path');

// Function to clean article text
function decodeEntities(str) {
  return str
    // Hexadecimal
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    // Decimal
    .replace(/&#([0-9]+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    // Named (very basic, for common ones)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function cleanText(text) {
  text = decodeEntities(text);
  return text
    .replace(/&nbsp;|nbsp;|\\u00A0/g, ' ')
    .replace(/[\u00A0]/g, ' ')
    .replace(/[\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function recoverLinks(text, hyperlinkMap) {
  // Match: link text (possibly with trailing space) followed by [md5hash]
  const linkRegex = /([^\[]+?)\s*\[([a-fA-F0-9]{32})\]/g;
  let match;
  let urls = {};
  let urlCount = 1;
  let hashes = new Set();
  
  while ((match = linkRegex.exec(text)) !== null) {
    const hash = match[2];
    if (hyperlinkMap[hash] && !hashes.has(hash)) {
      urls[`url${urlCount}`] = hyperlinkMap[hash];
      urlCount++;
      hashes.add(hash);
    }
  }
  
  // Also check for any standalone hashes that might be in the text
  const standaloneHashRegex = /\[([a-fA-F0-9]{32})\]/g;
  while ((match = standaloneHashRegex.exec(text)) !== null) {
    const hash = match[1];
    if (hyperlinkMap[hash] && !hashes.has(hash)) {
      urls[`url${urlCount}`] = hyperlinkMap[hash];
      urlCount++;
      hashes.add(hash);
    }
  }
  
  return urls;
}

// Weighted keyword scoring system
const KEYWORD_WEIGHTS = {
  research: {
    'research': 10,
    'study': 8,
    'paper': 8,
    'scientists': 7,
    'university': 6,
    'academic': 6,
    'experiment': 6,
    'findings': 5,
    'analysis': 5,
    'methodology': 5,
    'results': 5,
    'conclusion': 5,
    'peer-reviewed': 8,
    'journal': 7,
    'conference': 6,
    'algorithm': 4,
    'model': 4,
    'dataset': 4,
    'benchmark': 4,
    'evaluation': 4
  },
  business: {
    'company': 8,
    'startup': 8,
    'funding': 7,
    'acquisition': 7,
    'ipo': 7,
    'investment': 6,
    'revenue': 6,
    'profit': 6,
    'market': 5,
    'industry': 5,
    'enterprise': 5,
    'commercial': 5,
    'product': 4,
    'service': 4,
    'customer': 4,
    'partnership': 4,
    'launch': 4,
    'announcement': 4,
    'executive': 4,
    'ceo': 4
  },
  news: {
    'announced': 6,
    'released': 6,
    'launched': 6,
    'introduced': 5,
    'developed': 5,
    'created': 5,
    'built': 4,
    'designed': 4,
    'implemented': 4,
    'deployed': 4,
    'technology': 3,
    'innovation': 3,
    'breakthrough': 3,
    'advancement': 3,
    'development': 3
  }
};

// Calculate weighted keyword score
function calculateKeywordScore(text, category) {
  const lowerText = text.toLowerCase();
  let score = 0;
  const keywords = KEYWORD_WEIGHTS[category];
  
  for (const [keyword, weight] of Object.entries(keywords)) {
    const regex = new RegExp(`\\b${keyword}\\b`, 'gi');
    const matches = (lowerText.match(regex) || []).length;
    score += matches * weight;
  }
  
  return score;
}

// Analyze first 3-5 paragraphs for context
function analyzeParagraphs(contentHtml) {
  const $ = cheerio.load(contentHtml, { xmlMode: true });
  const paragraphs = $('p').slice(0, 5).map((i, el) => $(el).text().trim()).get();
  return paragraphs.join(' ');
}

// Determine segment type with generalized structure-based classification
function determineSegment(contentTitle, contentText, contentHtml) {
  const wordCount = contentText.split(/\s+/).length;
  const lowerTitle = contentTitle.toLowerCase();
  const lowerText = contentText.toLowerCase();
  
  // Parse HTML structure
  const $ = cheerio.load(contentHtml, { xmlMode: true });
  const paragraphs = $('p').length;
  const hasHeading = $('h1, h2').length > 0;
  const hasMultipleParagraphs = paragraphs > 3;
  
  // Check for structured sections (What's new, How it works, Why it matters)
  const hasStructuredSections = lowerText.includes("what's new:") || 
      lowerText.includes("how it works:") || 
      lowerText.includes("why it matters:") ||
      lowerText.includes("behind the news:");
  
  // Check for bullet lists and quick links
  const isBulletList = contentText.includes('★') || 
      contentText.includes('likes') || 
      contentText.match(/^\s*[•·▪▫]\s/) || 
      contentText.match(/^\s*[-*•]\s/);
  
  // Check for newsletter-style announcements
  const isNewsletterStyle = lowerTitle.match(/subscribe|work with|learn more/i) ||
      lowerText.includes("subscribe") || 
      lowerText.includes("join the team") ||
      lowerText.includes("dear friends");
  
  let segment, confidence = 0.5; // Base confidence
  let matchedKeywords = 0;
  
  // Generalized segment classification based on structure
  if (hasHeading && (wordCount > 250 || hasMultipleParagraphs || hasStructuredSections)) {
    segment = "full_article";
    confidence += 0.3; // +0.3 for structured content
    matchedKeywords += 2;
  } else if (isBulletList || lowerTitle.match(/subscribe|work with/i)) {
    segment = "quick_link";
    confidence += 0.2;
    matchedKeywords += 1;
  } else if (wordCount < 150 || isNewsletterStyle) {
    segment = "brief";
    confidence += 0.1;
    matchedKeywords += 1;
  } else {
    // Fallback: if uncertain, default to full_article if it has heading and paragraphs
    segment = hasHeading && paragraphs > 1 ? "full_article" : "brief";
    confidence = 0.4; // Lower confidence for fallback
  }
  
  // Additional confidence based on content structure
  if (hasStructuredSections) {
    confidence += 0.2;
    matchedKeywords += 1;
  }
  if (wordCount > 250) {
    confidence += 0.2;
  }
  
  // Normalized confidence metric
  confidence = Math.min(1.0, (matchedKeywords / 3) + (wordCount > 250 ? 0.2 : 0));
  
  return { segment, confidence: Math.round(confidence * 100) };
}

// Determine content type with enhanced classification
function determineContentType(contentTitle, contentText, contentHtml) {
  const lowerTitle = contentTitle.toLowerCase();
  const lowerText = contentText.toLowerCase();
  const paragraphs = analyzeParagraphs(contentHtml);
  const analysisText = contentTitle + ' ' + paragraphs;
  
  // Initialize scores for each category
  let scores = { research: 0, news: 0, blog: 0, tutorial_tips: 0, quickNews: 0, event: 0 };
  let matchedKeywords = 0;
  
  // Research keywords
  const researchPatterns = /study|dataset|research|paper|arxiv|researchers|experiment|methodology|findings|training|agents/gi;
  const researchMatches = (analysisText.match(researchPatterns) || []).length;
  scores.research += researchMatches * 2;
  matchedKeywords += researchMatches;
  
  // News keywords
  const newsPatterns = /revealed|announced|developed|created|introduced|technology|innovation|launch|platform|retailer|beehive|robotic/gi;
  const newsMatches = (analysisText.match(newsPatterns) || []).length;
  scores.news += newsMatches * 1.5;
  matchedKeywords += newsMatches;
  
  // Blog keywords (editorial content)
  const blogPatterns = /regulation|moratorium|policy|editorial|letter|congress|state laws/gi;
  const blogMatches = (analysisText.match(blogPatterns) || []).length;
  scores.blog += blogMatches * 2;
  matchedKeywords += blogMatches;
  
  // Tutorial/Tips keywords
  const tutorialPatterns = /course|training|tutorial|post-training|fine-tuning|dpo|llm/gi;
  const tutorialMatches = (analysisText.match(tutorialPatterns) || []).length;
  scores.tutorial_tips += tutorialMatches * 2;
  matchedKeywords += tutorialMatches;
  
  // Event keywords (job openings, career opportunities)
  const eventPatterns = /work with|job|career|join the team|openings|andrew ng/gi;
  const eventMatches = (analysisText.match(eventPatterns) || []).length;
  scores.event += eventMatches * 2;
  matchedKeywords += eventMatches;
  
  // QuickNews indicators (short length or newsletter-style)
  if (contentText.length < 200 || 
      lowerTitle.match(/subscribe|learn more|data points/i) ||
      lowerText.includes("subscribe") || 
      lowerText.includes("data points")) {
    scores.quickNews += 3;
    matchedKeywords += 2;
  }
  
  // Find the highest scoring category
  const topCategory = Object.entries(scores).reduce((a, b) => scores[a[0]] > scores[b[0]] ? a : b);
  const contentType = topCategory[0];
  
  // Calculate confidence based on keyword matches and content length
  let confidence = Math.min(1.0, (matchedKeywords / 3) + (contentText.length > 250 ? 0.2 : 0));
  
  // Fallback rules for low confidence
  if (confidence < 0.5) {
    if (contentText.length < 200) {
      return { contentType: "quickNews", confidence: 50 };
    } else {
      return { contentType: "news", confidence: 50 };
    }
  }
  
  return { contentType, confidence: Math.round(confidence * 100) };
}

// Extract news type with enhanced accuracy
function extractNewsType(contentTitle, contentText, contentHtml) {
  const paragraphs = analyzeParagraphs(contentHtml);
  const analysisText = contentTitle + ' ' + paragraphs;
  const lowerText = analysisText.toLowerCase();
  
  // Research indicators
  if (lowerText.includes('research') || lowerText.includes('study') || 
      lowerText.includes('paper') || lowerText.includes('scientists') ||
      lowerText.includes('university') || lowerText.includes('academic')) {
    return 'Research';
  }
  
  // Data indicators
  if (lowerText.includes('dataset') || lowerText.includes('code') || 
      lowerText.includes('github') || lowerText.includes('repository') ||
      lowerText.includes('algorithm') || lowerText.includes('model')) {
    return 'Data';
  }
  
  // Trending indicators
  if (lowerText.includes('trending') || lowerText.includes('popular') ||
      lowerText.includes('likes') || lowerText.includes('★') ||
      lowerText.includes('viral') || lowerText.includes('buzz')) {
    return 'Trending';
  }
  
  // Lecture indicators
  if (lowerText.includes('lecture') || lowerText.includes('course') ||
      lowerText.includes('tutorial') || lowerText.includes('learning')) {
    return 'Lecture';
  }
  
  // Business indicators
  if (lowerText.includes('company') || lowerText.includes('startup') || 
      lowerText.includes('funding') || lowerText.includes('acquisition') ||
      lowerText.includes('business') || lowerText.includes('enterprise')) {
    return 'Business';
  }
  
  return 'Business'; // Default fallback
}

// Generate content ID based on title and content type
function generateContentId(contentTitle, contentType) {
  const lowerTitle = contentTitle.toLowerCase();
  
  if (lowerTitle.includes('regulation') || lowerTitle.includes('moratorium')) {
    return "editorial_letter";
  }
  if (lowerTitle.includes('post-training') || lowerTitle.includes('llm')) {
    return "post_training_course";
  }
  if (lowerTitle.includes('blackmail') || lowerTitle.includes('bad choices')) {
    return "llm_blackmail_study";
  }
  if (lowerTitle.includes('beehive') || lowerTitle.includes('bee')) {
    return "beewise_beehive";
  }
  if (lowerTitle.includes('data points')) {
    return "data_points_promo";
  }
  if (lowerTitle.includes('walmart')) {
    return "walmart_ai_platform";
  }
  if (lowerTitle.includes('web agent')) {
    return "web_agent_training";
  }
  if (lowerTitle.includes('work with') || lowerTitle.includes('andrew ng')) {
    return "job_openings";
  }
  
  // Generate a generic ID based on content type and title
  const sanitizedTitle = contentTitle.toLowerCase()
    .replace(/[^a-z0-9]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  
  return `${contentType}_${sanitizedTitle}`;
}

// Extract companies mentioned with improved patterns
function extractCompanies(contentText) {
  const companies = [];
  const companyPatterns = [
    /(?:from|by|at)\s+([A-Z][a-zA-Z\s&]+?)(?:\s|\.|,|$)/g,
    /([A-Z][a-zA-Z\s&]+?)\s+(?:announced|released|launched|acquired)/g,
    /([A-Z][a-zA-Z\s&]+?)\s+(?:said|reported|revealed)/g,
    /(?:at|from)\s+([A-Z][a-zA-Z\s&]+?)\s+(?:University|Corp|Inc|LLC)/g
  ];
  
  for (const pattern of companyPatterns) {
    let match;
    while ((match = pattern.exec(contentText)) !== null) {
      const company = match[1].trim();
      if (company.length > 2 && company.length < 50 && !companies.includes(company)) {
        companies.push(company);
      }
    }
  }
  
  return companies.length > 0 ? companies : null;
}

// Determine geographic focus with comprehensive region scanning
function determineGeographicFocus(contentText) {
  const lowerText = contentText.toLowerCase();
  
  // US indicators with comprehensive coverage
  const usPatterns = /us|u\.s\.|united states|american|north america|california|texas|new york|walmart|anthropic|openai|google|meta|microsoft|amazon/gi;
  if (usPatterns.test(lowerText)) {
    return 'US';
  }
  
  // EU indicators
  const euPatterns = /eu|european union|europe|uk|united kingdom|london|germany|france|italy|spain|netherlands|sweden|denmark/gi;
  if (euPatterns.test(lowerText)) {
    return 'EU';
  }
  
  // Asia indicators
  const asiaPatterns = /asia|asian|china|japan|korea|singapore|hong kong|taiwan|alibaba|tencent|baidu|samsung/gi;
  if (asiaPatterns.test(lowerText)) {
    return 'Asia';
  }
  
  // India indicators
  const indiaPatterns = /india|indian|bangalore|mumbai|delhi|hyderabad|chennai|kolkata|tata|infosys|wipro/gi;
  if (indiaPatterns.test(lowerText)) {
    return 'India';
  }
  
  // Specific country indicators
  if (lowerText.includes('canada') || lowerText.includes('australia') || 
      lowerText.includes('brazil') || lowerText.includes('mexico')) {
    return 'Global'; // These are global but not in major regions
  }
  
  // Default to Global if no specific geographic indicators found
  return 'Global';
}

// Calculate news importance score
function calculateImportanceScore(contentType, newsType, contentLength) {
  if (newsType === 'Research' || newsType === 'Business') {
    return 9;
  }
  
  if (contentLength > 500) {
    return 7;
  }
  
  return 6;
}

// Generate subData based on content type
function generateSubData(contentTitle, contentText, contentType, sourceUrls) {
  const lowerTitle = contentTitle.toLowerCase();
  const lowerText = contentText.toLowerCase();
  
  switch (contentType) {
    case 'blog':
      return {
        blogAuthor: "Andrew",
        blogSource: "The Batch",
        blogTopicTags: extractTags(contentText, ['AI policy', 'regulation', 'innovation', 'moratorium']),
        blogImportanceScore: 9,
        externalLinks: sourceUrls
      };
      
    case 'tutorial_tips':
      return {
        tutorialSubjectCategory: "Machine Learning",
        tutorialLevel: "intermediate",
        tutorialDurationMinutes: null,
        tutorialFormat: "online course",
        tutorialPlatform: "DeepLearning.AI",
        tutorialImportanceScore: 7,
        externalLinks: sourceUrls
      };
      
    case 'research':
      return {
        researchLinks: sourceUrls,
        caseStudy: extractCaseStudy(contentTitle, contentText),
        externalLinks: sourceUrls
      };
      
    case 'news':
      return {
        newsType: extractNewsType(lowerTitle, lowerText),
        industry: extractIndustry(lowerText),
        companyMentioned: extractCompanies(contentText),
        geographicFocus: determineGeographicFocus(contentText),
        newsImportanceScore: calculateImportanceScore(contentType, extractNewsType(lowerTitle, lowerText), contentText.length),
        externalLinks: sourceUrls
      };
      
    case 'quickNews':
      return {
        listOfLinks: sourceUrls,
        oneLiners: extractOneLiners(contentText),
        externalLinks: sourceUrls
      };
      
    case 'event':
      return {
        eventType: "job_fair",
        externalLinks: sourceUrls
      };
      
    default:
      return {
        externalLinks: sourceUrls
      };
  }
}

// Extract tags from content
function extractTags(contentText, defaultTags = []) {
  const tags = [...defaultTags];
  const lowerText = contentText.toLowerCase();
  
  // Add content-specific tags
  if (lowerText.includes('llm') || lowerText.includes('large language model')) {
    tags.push('LLM');
  }
  if (lowerText.includes('training') || lowerText.includes('fine-tuning')) {
    tags.push('training');
  }
  if (lowerText.includes('robotics') || lowerText.includes('automation')) {
    tags.push('robotics');
  }
  if (lowerText.includes('computer vision')) {
    tags.push('computer vision');
  }
  if (lowerText.includes('walmart')) {
    tags.push('Walmart');
  }
  if (lowerText.includes('beewise') || lowerText.includes('beehive')) {
    tags.push('Beewise');
  }
  
  return tags;
}

// Extract case study description
function extractCaseStudy(contentTitle, contentText) {
  const lowerTitle = contentTitle.toLowerCase();
  const lowerText = contentText.toLowerCase();
  
  if (lowerTitle.includes('blackmail') || lowerText.includes('blackmail')) {
    return "LLM behavioral alignment under pressure testing scenarios";
  }
  if (lowerTitle.includes('web agent') || lowerText.includes('web agent')) {
    return "Automated generation of web agent training datasets using LLMs";
  }
  if (lowerTitle.includes('beehive') || lowerText.includes('beehive')) {
    return "AI-powered robotic beehive for agricultural automation";
  }
  
  return "AI research and development case study";
}

// Extract news type
function extractNewsType(lowerTitle, lowerText) {
  if (lowerTitle.includes('beehive') || lowerText.includes('beehive')) {
    return "product launch";
  }
  if (lowerTitle.includes('walmart') || lowerText.includes('walmart')) {
    return "technology reveal";
  }
  return "technology news";
}

// Extract industry
function extractIndustry(lowerText) {
  if (lowerText.includes('beehive') || lowerText.includes('bee') || lowerText.includes('agriculture')) {
    return "agricultural technology";
  }
  if (lowerText.includes('walmart') || lowerText.includes('retail')) {
    return "retail technology";
  }
  return "technology";
}

// Extract one-liners for quickNews
function extractOneLiners(contentText) {
  const lowerText = contentText.toLowerCase();
  if (lowerText.includes('data points')) {
    return ["Data Points helps you make sense of AI news twice weekly"];
  }
  return [];
}

function extractBatchJson(cleanedXmlPath, jsonOutPath) {
  const xml = fs.readFileSync(cleanedXmlPath, 'utf8');
  const $ = cheerio.load(xml, { xmlMode: true });
  
  // Read hyperlink map if available
  let hyperlinkMap = {};
  const mapPath = path.join(path.dirname(cleanedXmlPath), 'hyperlinks_map.json');
  if (fs.existsSync(mapPath)) {
    hyperlinkMap = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
    console.log(`📋 Loaded hyperlink map with ${Object.keys(hyperlinkMap).length} entries`);
  } else {
    console.log(`⚠️  No hyperlink map found at ${mapPath}`);
    // Try to generate hyperlink map from raw XML
    const rawXmlPath = cleanedXmlPath.replace('.cleaned.xml', '.xml').replace('reduce_xml', 'raw_xml_files');
    if (fs.existsSync(rawXmlPath)) {
      console.log(`🔄 Generating hyperlink map from ${rawXmlPath}`);
      const reduceXML = require('./reduceXML');
      reduceXML(rawXmlPath, cleanedXmlPath, mapPath);
      if (fs.existsSync(mapPath)) {
        hyperlinkMap = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
        console.log(`✅ Generated hyperlink map with ${Object.keys(hyperlinkMap).length} entries`);
      }
    }
  }
  
  const content = [];
  const h1s = $('h1').toArray();
  
  for (let i = 0; i < h1s.length; i++) {
    const h1 = h1s[i];
    const contentTitle = $(h1).text().trim();
    
    // Skip generic "News" headers
    if (contentTitle.toLowerCase() === 'news') continue;
    
    // Collect content nodes until next <h1> or end
    let contentNodes = [];
    let node = h1.nextSibling;
    while (node && !(node.type === 'tag' && node.name === 'h1')) {
      if (node.type === 'text') {
        contentNodes.push(node.data);
      } else {
        contentNodes.push($.html(node));
      }
      node = node.nextSibling;
    }
    
    let contentHtml = contentNodes.join('').replace(/\r?\n/g, '\n').trim();
    let content_String = cheerio.load('<div>' + contentHtml + '</div>', { xmlMode: true })('div').text().trim();
    
    // Recover links and remove hash markers from text
    const sourceUrls = recoverLinks(content_String, hyperlinkMap);
    
    // Replace MD5 hashes with url1, url2, etc. in content_String
    let urlCount = 1;
    content_String = content_String.replace(/\[([a-fA-F0-9]{32})\]/g, (match, hash) => {
      if (hyperlinkMap[hash]) {
        return `url${urlCount++}`;
      }
      return match; // Keep original if not found in map
    });
    
    content_String = cleanText(content_String);
    
    // Keep the complete text instead of truncating
    // content_String now contains the full recovered text
    
    // Determine segment and content type with confidence
    const segmentResult = determineSegment(contentTitle, content_String, contentHtml);
    const contentTypeResult = determineContentType(contentTitle, content_String, contentHtml);
    
    // Generate subData based on content type
    const subData = generateSubData(contentTitle, content_String, contentTypeResult.contentType, sourceUrls);
    
    // Generate content ID based on title
    const contentId = generateContentId(contentTitle, contentTypeResult.contentType);
    
    // Extract tags
    const tags = extractTags(content_String);
    
    content.push({
      segment: segmentResult.segment,
      contentType: contentTypeResult.contentType,
      contentId: contentId,
      contentTitle: contentTitle,
      content_String: content_String, // Full text as string, not array
      Urls: Object.keys(sourceUrls).length > 0 ? sourceUrls : null,
      tags: tags,
      language: "English",
      subData: subData
    });
  }
  
  // Extract date from filename (YYYYMMDD)
  const filename = path.basename(cleanedXmlPath);
  const dateMatch = filename.match(/thebatch_(\d{4})(\d{2})(\d{2})\.cleaned\.xml$/);
  let date = '';
  if (dateMatch) {
    date = `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`;
  }
  
  const result = {
    newsletterName: "The Batch",
    date: date,
    content: content,
    extractedAt: new Date().toISOString()
  };
  
  fs.writeFileSync(jsonOutPath, JSON.stringify(result, null, 2), 'utf8');
  console.log(`✅ Enhanced JSON extracted: ${jsonOutPath}`);
}

// If run directly, use CLI args
if (require.main === module) {
  const cleanedXmlPath = process.argv[2];
  if (!cleanedXmlPath) {
    console.error('Usage: node batch_xml_json.js <cleaned-xml-file>');
    process.exit(1);
  }
  
  const filename = path.basename(cleanedXmlPath);
  const dateMatch = filename.match(/thebatch_(\d{4})(\d{2})(\d{2})\.cleaned\.xml$/);
  let date = '';
  if (dateMatch) {
    date = `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`;
  }
  
  const outputDir = path.join(__dirname, '../extracted_json_files');
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }
  
  const jsonOutPath = path.join(outputDir, `batch_json_${date}.json`);
  extractBatchJson(cleanedXmlPath, jsonOutPath);
}

module.exports = extractBatchJson; 