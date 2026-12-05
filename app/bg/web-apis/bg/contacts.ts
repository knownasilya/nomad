import * as drives from '../../hyper/drives';
import * as shellAPI from './shell';

// typedefs
// =

/**
 * @typedef {Object} NomadContactPublicAPIContactRecord
 * @prop {string} url
 * @prop {string} title
 * @prop {string} description
 */

// exported api
// =

export default {
  /**
   * @returns {Promise<NomadContactPublicAPIContactRecord>}
   */
  async requestProfile() {
    var url = await shellAPI.selectDriveDialog.call(this, {
      tag: 'contact',
      writable: true,
    });
    let info = await drives
      .getDriveInfo(url, { ignoreCache: false, onlyCache: true })
      .catch((): Partial<drives.DriveInfo> => ({}));
    return {
      url,
      title: info.title || '',
      description: info.description || '',
    };
  },

  /**
   * @returns {Promise<NomadContactPublicAPIContactRecord>}
   */
  async requestContact() {
    var url = await shellAPI.selectDriveDialog.call(this, {
      tag: 'contact',
      writable: false,
    });
    let info = await drives
      .getDriveInfo(url, { ignoreCache: false, onlyCache: true })
      .catch((): Partial<drives.DriveInfo> => ({}));
    return {
      url,
      title: info.title || '',
      description: info.description || '',
    };
  },

  /**
   * @returns {Promise<Array<NomadContactPublicAPIContactRecord>>}
   */
  async requestContacts() {
    var urls = await shellAPI.selectDriveDialog.call(this, {
      tag: 'contact',
      allowMultiple: true,
      writable: false,
    });
    let infos = await Promise.all(
      urls.map((url) =>
        drives.getDriveInfo(url, { ignoreCache: false, onlyCache: true }).catch((e) => ({}))
      )
    );
    return infos.map((info) => ({
      url: info.url,
      title: info.title || '',
      description: info.description || '',
    }));
  },

  /**
   * @param {string} url
   * @returns {Promise<void>}
   */
  async requestAddContact(url) {
    return shellAPI.saveDriveDialog.call(this, url, { tags: 'contact' });
  },

  /**
   * @returns {Promise<Array<NomadContactPublicAPIContactRecord>>}
   */
  async list() {
    return shellAPI.listDrives.call(this, { tag: 'contact', writable: false });
  },

  async remove(url) {
    return shellAPI.unsaveDrive.call(this, url);
  },
};
