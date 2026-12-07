const mm = require('music-metadata');

/**
 * Writes the edited tags to the audio file with music-metadata, which updates
 * the tag format the file already uses (ID3v2, Vorbis comments, MP4, ...).
 *
 * @param {string} filePath
 * @param {{title?: string, artist?: string, album?: string, trackNumber?: number|string, year?: number|string}} tags
 * @param {{data: Uint8Array, format: string}} [cover] New front cover
 * @returns {Promise<boolean>} false when the file format cannot be written
 */
async function writeTags(filePath, tags, cover) {
  const metadata = await mm.parseFile(filePath);

  // ID3v2.2 and ID3v2.3 tags are rewritten as ID3v2.4. That replaces the whole
  // tag, so the fields read from it are written back along with the edits.
  const replaceId3 = metadata.format.tagTypes.some(type => type === 'ID3v2.2' || type === 'ID3v2.3');
  const patch = replaceId3 ? { ...metadata.common } : {};
  delete patch.chapters;

  if (tags.title) patch.title = tags.title;
  if (tags.artist) patch.artist = tags.artist;
  if (tags.album) patch.album = tags.album;
  if (tags.trackNumber) patch.trackNumber = Number(tags.trackNumber);
  if (tags.year) {
    patch.year = Number(tags.year);
    // The date takes precedence over the year: do not keep the old one
    delete patch.date;
  }
  if (cover) {
    // Replace the front cover, keep the other embedded pictures
    const others = (metadata.common.picture || []).filter(picture => picture.type && picture.type !== 'Cover (front)');
    patch.picture = [{ ...cover, type: 'Cover (front)', description: 'Album Art' }, ...others];
  }

  try {
    await mm.updateFile(filePath, patch, replaceId3 ? { replaceId3: true } : {});
    return true;
  } catch (error) {
    if (error instanceof mm.UnsupportedFormatError || error instanceof mm.UnsupportedFeatureError) {
      console.log(`[LocalFiles] Tags cannot be written to this file: ${error.message}`);
      return false;
    }
    throw error;
  }
}

module.exports = { writeTags };
