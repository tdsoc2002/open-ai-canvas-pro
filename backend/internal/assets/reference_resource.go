package assets

import (
	"errors"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

type ReferenceRepository interface {
	ResourceForUser(ownerID, id string) (*model.Resource, error)
	Resource(id string) (*model.Resource, error)
	PublishedOfficialResource(id string) (bool, error)
	OfficialAssetByResourceID(id string) (*model.OfficialAsset, error)
	OfficialAssetImportedByUser(assetID, ownerID string) (bool, error)
	RetainedOfficialResourceByUser(ownerID, id string) (bool, error)
}

// ReferenceResource 只解析输入引用。结果回写和资源变更仍须校验资源归属。
// ownerID 是当前空间的内容归属键，不能回退到团队成员的个人账号。
func ReferenceResource(repo ReferenceRepository, ownerID, resourceID string) (*model.Resource, error) {
	resource, err := repo.ResourceForUser(ownerID, resourceID)
	if err == nil || !errors.Is(err, gorm.ErrRecordNotFound) {
		return resource, err
	}
	return OfficialResource(repo, ownerID, resourceID)
}

// OfficialResource 允许已发布资源，并保留当前空间已有的官方引用。
func OfficialResource(repo ReferenceRepository, ownerID, resourceID string) (*model.Resource, error) {
	published, checkErr := repo.PublishedOfficialResource(resourceID)
	if checkErr != nil {
		return nil, checkErr
	}
	if published {
		return repo.Resource(resourceID)
	}
	official, officialErr := repo.OfficialAssetByResourceID(resourceID)
	if officialErr != nil {
		return nil, officialErr
	}
	if official.Status != model.OfficialAssetStatusUnpublished {
		return nil, gorm.ErrRecordNotFound
	}
	allowed, err := repo.OfficialAssetImportedByUser(official.ID, ownerID)
	if err == nil && !allowed {
		allowed, err = repo.RetainedOfficialResourceByUser(ownerID, resourceID)
	}
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, gorm.ErrRecordNotFound
	}
	return repo.Resource(resourceID)
}
