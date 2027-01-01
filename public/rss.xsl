<?xml version="1.0" encoding="UTF-8"?>
<!-- What a browser shows for /rss.xml and /en/rss.xml: a subscription page in the feed's own language. Feed readers ignore it.
     Chrome removed XSLT in 2026; there, and wherever else it goes, rss.css styles the feed's own elements instead, so keep
     the two in step. Both styles of page use rss.css. -->
<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:atom="http://www.w3.org/2005/Atom" exclude-result-prefixes="atom">
  <xsl:output method="html" encoding="UTF-8" doctype-system="about:legacy-compat"/>
  <xsl:template match="/rss/channel">
    <xsl:variable name="zh" select="starts-with(language, 'zh')"/>
    <html lang="{language}" data-theme="dark">
      <head>
        <meta charset="utf-8"/>
        <meta name="viewport" content="width=device-width, initial-scale=1"/>
        <title>RSS · <xsl:value-of select="title"/></title>
        <link rel="icon" type="image/svg+xml" href="/favicon.svg"/>
        <!-- The theme chosen on the site, as its pages read it. -->
        <script>try { if (localStorage.getItem('theme') === 'light') document.documentElement.setAttribute('data-theme', 'light'); } catch (error) {}</script>
        <link rel="stylesheet" href="/rss.css"/>
      </head>
      <body>
        <main>
          <a class="brand" href="{link}"><img src="/brand-mark.svg" width="28" height="28" alt=""/>Kosa Tomoro</a>
          <h1><xsl:choose><xsl:when test="$zh">用 RSS 订阅</xsl:when><xsl:otherwise>Subscribe by RSS</xsl:otherwise></xsl:choose></h1>
          <p class="lead"><xsl:choose>
            <xsl:when test="$zh">把下面的地址复制到 RSS 阅读器里，有新文章时，它会自己出现。</xsl:when>
            <xsl:otherwise>Copy the address below into a feed reader, and new posts will come to you.</xsl:otherwise>
          </xsl:choose></p>
          <p class="address"><xsl:value-of select="atom:link[@rel = 'self']/@href"/></p>
          <xsl:if test="item">
            <h2><xsl:choose><xsl:when test="$zh">最近文章</xsl:when><xsl:otherwise>Recent posts</xsl:otherwise></xsl:choose></h2>
            <ul>
              <xsl:for-each select="item">
                <li>
                  <h3><a href="{link}"><xsl:value-of select="title"/></a></h3>
                  <p><xsl:value-of select="description"/></p>
                </li>
              </xsl:for-each>
            </ul>
          </xsl:if>
        </main>
      </body>
    </html>
  </xsl:template>
</xsl:stylesheet>
